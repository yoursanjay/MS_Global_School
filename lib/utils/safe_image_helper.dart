import 'dart:convert';
import 'dart:typed_data';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/foundation.dart' show debugPrint, kDebugMode;
import 'package:flutter/material.dart';

import '../config/api_config.dart';

/// Centralized safe image helper that validates image sources and prevents
/// runtime exceptions (FormatException, ArgumentError, UriException) during
/// widget builds.
class SafeImageHelper {
  SafeImageHelper._();

  /// Validates whether [url] is a valid HTTP or HTTPS URL with a non-empty host.
  static bool isValidHttpUrl(String? url) {
    if (url == null) return false;
    final trimmed = url.trim();
    if (trimmed.isEmpty) return false;
    final uri = Uri.tryParse(trimmed);
    return uri != null &&
        !ApiConfig.isDisabledBackendUrl(trimmed) &&
        uri.hasScheme &&
        (uri.scheme == 'http' || uri.scheme == 'https') &&
        uri.host.isNotEmpty;
  }

  /// Checks if [path] looks like a bundled Flutter asset.
  static bool isAssetPath(String? path) {
    if (path == null) return false;
    final trimmed = path.trim();
    return trimmed.startsWith('assets/');
  }

  /// Safely decodes a base64 string or data URI into bytes.
  ///
  /// Returns `null` if the input is null, empty, malformed, or not valid base64,
  /// without throwing any exceptions.
  static Uint8List? safeBase64Decode(String? source) {
    if (source == null) return null;
    var trimmed = source.trim();
    if (trimmed.isEmpty) return null;

    // Do not attempt to base64-decode obvious URLs or asset paths
    if (isValidHttpUrl(trimmed) || isAssetPath(trimmed)) {
      return null;
    }

    // Strip data URI scheme if present (e.g., "data:image/png;base64,")
    if (trimmed.toLowerCase().startsWith('data:')) {
      final match = RegExp(
        r'^data:image/[A-Za-z0-9.+-]+;base64,',
        caseSensitive: false,
      ).firstMatch(trimmed);
      if (match == null) return null;
      trimmed = trimmed.substring(match.end);
    }

    // Remove any whitespace, newlines, or carriage returns
    var cleaned = trimmed.replaceAll(RegExp(r'\s+'), '');
    if (cleaned.isEmpty) return null;

    // Pad with '=' if length is not a multiple of 4
    final remainder = cleaned.length % 4;
    if (remainder != 0) {
      cleaned = cleaned.padRight(cleaned.length + (4 - remainder), '=');
    }

    try {
      final bytes = base64Decode(cleaned);
      return bytes.isNotEmpty ? bytes : null;
    } catch (_) {
      return null;
    }
  }

  /// Returns an [ImageProvider] for [source] if valid, or [fallback] if not.
  static ImageProvider? safeImageProvider(
    String? source, {
    ImageProvider? fallback,
  }) {
    if (source == null) return fallback;
    final trimmed = source.trim();
    if (trimmed.isEmpty) return fallback;

    if (isValidHttpUrl(trimmed)) {
      return CachedNetworkImageProvider(trimmed);
    }

    if (isAssetPath(trimmed)) {
      return AssetImage(trimmed);
    }

    final bytes = safeBase64Decode(trimmed);
    if (bytes != null) {
      return MemoryImage(bytes);
    }

    return fallback;
  }

  /// Builds a safe [Widget] rendering the image [source], gracefully falling back
  /// to [fallback] on any failure or invalid data.
  static Widget buildImage({
    required String? source,
    BoxFit fit = BoxFit.cover,
    double? width,
    double? height,
    int? cacheWidth,
    int? cacheHeight,
    Alignment alignment = Alignment.center,
    Widget? placeholder,
    required Widget fallback,
  }) {
    if (source == null) return fallback;
    final trimmed = source.trim();
    if (trimmed.isEmpty) return fallback;

    if (isValidHttpUrl(trimmed)) {
      return _RetryingCachedImage(
        imageUrl: trimmed,
        fit: fit,
        width: width,
        height: height,
        cacheWidth: cacheWidth,
        cacheHeight: cacheHeight,
        alignment: alignment,
        placeholder: placeholder ?? fallback,
        fallback: fallback,
      );
    }

    if (isAssetPath(trimmed)) {
      return Image.asset(
        trimmed,
        fit: fit,
        width: width,
        height: height,
        cacheWidth: cacheWidth,
        cacheHeight: cacheHeight,
        alignment: alignment,
        errorBuilder: (context, error, stackTrace) => fallback,
      );
    }

    final bytes = safeBase64Decode(trimmed);
    if (bytes != null) {
      return Image.memory(
        bytes,
        fit: fit,
        width: width,
        height: height,
        cacheWidth: cacheWidth,
        cacheHeight: cacheHeight,
        alignment: alignment,
        errorBuilder: (context, error, stackTrace) => fallback,
      );
    }

    return fallback;
  }
}

class _RetryingCachedImage extends StatefulWidget {
  const _RetryingCachedImage({
    required this.imageUrl,
    required this.fit,
    required this.alignment,
    required this.placeholder,
    required this.fallback,
    this.width,
    this.height,
    this.cacheWidth,
    this.cacheHeight,
  });

  final String imageUrl;
  final BoxFit fit;
  final Alignment alignment;
  final Widget placeholder;
  final Widget fallback;
  final double? width;
  final double? height;
  final int? cacheWidth;
  final int? cacheHeight;

  @override
  State<_RetryingCachedImage> createState() => _RetryingCachedImageState();
}

class _RetryingCachedImageState extends State<_RetryingCachedImage> {
  static const _maxRetries = 2;
  int _retryCount = 0;
  bool _retryScheduled = false;

  @override
  void didUpdateWidget(covariant _RetryingCachedImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageUrl != widget.imageUrl) {
      _retryCount = 0;
      _retryScheduled = false;
    }
  }

  void _scheduleRetry(Object error) {
    if (_retryCount >= _maxRetries ||
        _retryScheduled ||
        _isPermanentHttpFailure(error)) {
      return;
    }

    _retryScheduled = true;
    final retryingUrl = widget.imageUrl;
    Future<void>.delayed(Duration(milliseconds: 300 * (1 << _retryCount)), () {
      if (!mounted || widget.imageUrl != retryingUrl) return;
      setState(() {
        _retryCount++;
        _retryScheduled = false;
      });
    });
  }

  bool _isPermanentHttpFailure(Object error) => RegExp(
    r'status(?:code)?\s*[:=]?\s*(400|401|403|404|410)\b',
  ).hasMatch(error.toString().toLowerCase());

  void _logImageRequestFailure(Object error) {
    if (!kDebugMode) return;

    final uri = Uri.tryParse(widget.imageUrl);
    final safeUrl = uri == null
        ? '<invalid-url>'
        : uri
              .replace(queryParameters: const <String, String>{}, fragment: '')
              .toString();
    final status = RegExp(
      r'(?:status(?:code)?|http)\D{0,12}([1-5]\d{2})',
      caseSensitive: false,
    ).firstMatch(error.toString())?.group(1);
    debugPrint(
      'Profile image request failed: httpStatus=${status ?? 'unknown'}, '
      'url=$safeUrl, errorType=${error.runtimeType}',
    );
  }

  @override
  Widget build(BuildContext context) {
    return CachedNetworkImage(
      key: ValueKey('${widget.imageUrl}:$_retryCount'),
      imageUrl: widget.imageUrl,
      fit: widget.fit,
      width: widget.width,
      height: widget.height,
      alignment: widget.alignment,
      memCacheWidth: widget.cacheWidth,
      memCacheHeight: widget.cacheHeight,
      maxWidthDiskCache: widget.cacheWidth,
      maxHeightDiskCache: widget.cacheHeight,
      placeholder: (context, url) => widget.placeholder,
      errorWidget: (context, url, error) {
        _logImageRequestFailure(error);
        _scheduleRetry(error);
        return _retryScheduled ? widget.placeholder : widget.fallback;
      },
    );
  }
}
