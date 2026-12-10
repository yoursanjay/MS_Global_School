import 'dart:convert';

import 'package:flutter/foundation.dart';

import 'main_page_info_repository.dart';
import 'preferences_service.dart';

class SplashConfigService extends ChangeNotifier {
  static const _imageKey = 'splash_image_base64';
  static const _titleKey = 'splash_title';
  static const _subtitleKey = 'splash_subtitle';
  static const _sinceKey = 'splash_since';
  static const _quoteKey = 'splash_quote';
  static const _imageScaleKey = 'splash_image_scale';
  static const _imageOffsetXKey = 'splash_image_offset_x';
  static const _imageOffsetYKey = 'splash_image_offset_y';

  SplashConfigService({MainPageInfoRepository? repository})
    : _repository = repository ?? MainPageInfoRepository() {
    initialization = _load();
  }

  final MainPageInfoRepository _repository;
  late final Future<void> initialization;
  String? imageBase64;
  String title = '';
  String subtitle = '';
  String since = '';
  String quote = '';
  double imageScale = 1.0;
  double imageOffsetX = 0.0;
  double imageOffsetY = 0.0;

  Future<void> _load() async {
    final cached = await PreferencesService.getStrings([
      _imageKey,
      _titleKey,
      _subtitleKey,
      _sinceKey,
      _quoteKey,
      _imageScaleKey,
      _imageOffsetXKey,
      _imageOffsetYKey,
    ]);

    final img = cached[_imageKey];
    final t = cached[_titleKey];
    final s = cached[_subtitleKey];
    final y = cached[_sinceKey];
    final q = cached[_quoteKey];
    final scale = cached[_imageScaleKey];
    final offX = cached[_imageOffsetXKey];
    final offY = cached[_imageOffsetYKey];

    imageBase64 = img;
    if (t != null && t.isNotEmpty) title = t;
    if (s != null && s.isNotEmpty) subtitle = s;
    if (y != null) since = y;
    if (q != null && q.isNotEmpty) quote = q;
    imageScale = _parseFiniteDouble(scale, imageScale);
    imageOffsetX = _parseFiniteDouble(offX, imageOffsetX);
    imageOffsetY = _parseFiniteDouble(offY, imageOffsetY);

    notifyListeners();

    try {
      final saved = await _repository.getMainPageInfo();

      // Server authoritative: overwrite local splash values and persist
      title = saved.splashScreen.title;
      await PreferencesService.setString(_titleKey, title);

      subtitle = saved.splashScreen.subtitle;
      await PreferencesService.setString(_subtitleKey, subtitle);

      since = saved.splashScreen.sinceYear;
      await PreferencesService.setString(_sinceKey, since);

      quote = saved.splashScreen.quote;
      await PreferencesService.setString(_quoteKey, quote);

      // image may be base64 or an HTTP/HTTPS URL - store as-is and let widgets choose how to render
      imageBase64 = saved.splashScreen.image;
      await PreferencesService.setString(_imageKey, imageBase64!);

      imageScale = saved.splashScreen.imageScale;
      await PreferencesService.setString(_imageScaleKey, imageScale.toString());

      imageOffsetX = saved.splashScreen.imageOffsetX;
      await PreferencesService.setString(
        _imageOffsetXKey,
        imageOffsetX.toString(),
      );

      imageOffsetY = saved.splashScreen.imageOffsetY;
      await PreferencesService.setString(
        _imageOffsetYKey,
        imageOffsetY.toString(),
      );
    } catch (error) {
      // Keep the cached values if the server is temporarily unavailable.
      debugPrint('Unable to load splash configuration (${error.runtimeType}).');
    }

    notifyListeners();
  }

  Future<void> reloadForEditor() async {
    try {
      final saved = await _repository.getSplashScreen();
      title = saved.splashScreen.title;
      subtitle = saved.splashScreen.subtitle;
      since = saved.splashScreen.sinceYear;
      quote = saved.splashScreen.quote;
      imageBase64 = saved.splashScreen.image;
      imageScale = saved.splashScreen.imageScale;
      imageOffsetX = saved.splashScreen.imageOffsetX;
      imageOffsetY = saved.splashScreen.imageOffsetY;

      await PreferencesService.setString(_titleKey, title);
      await PreferencesService.setString(_subtitleKey, subtitle);
      await PreferencesService.setString(_sinceKey, since);
      await PreferencesService.setString(_quoteKey, quote);
      await PreferencesService.setString(_imageKey, imageBase64 ?? '');
      await PreferencesService.setString(_imageScaleKey, imageScale.toString());
      await PreferencesService.setString(
        _imageOffsetXKey,
        imageOffsetX.toString(),
      );
      await PreferencesService.setString(
        _imageOffsetYKey,
        imageOffsetY.toString(),
      );
    } catch (error) {
      debugPrint(
        'Unable to load authenticated splash configuration (${error.runtimeType}).',
      );
    }
    notifyListeners();
  }

  Future<bool> save({
    String? imageBase64,
    String? title,
    String? subtitle,
    String? since,
    String? quote,
    double? imageScale,
    double? imageOffsetX,
    double? imageOffsetY,
  }) async {
    // Backend-first save: attempt to persist to server and only update local cache on success.
    try {
      // Build splash payload using current in-memory state overridden by arguments
      final newTitle = title ?? this.title;
      final newSubtitle = subtitle ?? this.subtitle;
      final newQuote = quote ?? this.quote;
      final newSince = (since ?? this.since).trim();
      final trimmedSince = newSince;
      if (trimmedSince.isNotEmpty) {
        final year = int.tryParse(trimmedSince);
        final currentYear = DateTime.now().year;
        if (trimmedSince.length != 4 ||
            year == null ||
            year < 1000 ||
            year > currentYear) {
          return false;
        }
      }
      var newImage = imageBase64 ?? this.imageBase64 ?? '';
      final newImageScale = _finiteOr(imageScale ?? this.imageScale, 1.0);
      final newImageOffsetX = _finiteOr(imageOffsetX ?? this.imageOffsetX, 0.0);
      final newImageOffsetY = _finiteOr(imageOffsetY ?? this.imageOffsetY, 0.0);

      // If image looks like base64 (not a URL), upload it first so DB stores a reachable URL.
      if (newImage.isNotEmpty && !newImage.startsWith('http')) {
        try {
          final bytes = base64Decode(newImage);
          final uploadedUrl = await _repository.uploadPoster(
            fileName: 'splash-${DateTime.now().millisecondsSinceEpoch}.png',
            bytes: bytes,
          );
          newImage = uploadedUrl;
        } catch (error) {
          debugPrint('Unable to upload splash image (${error.runtimeType}).');
          return false;
        }
      }

      final payload = {
        'title': newTitle,
        'subtitle': newSubtitle,
        'quote': newQuote,
        'image': newImage,
        'sinceYear': newSince,
        'imageScale': newImageScale,
        'imageOffsetX': newImageOffsetX,
        'imageOffsetY': newImageOffsetY,
        'enabled': true,
      };

      final updated = await _repository.updateSplashScreen(payload);

      // Update local state and preferences only after successful backend save
      if (updated.splashScreen.title.isNotEmpty) {
        this.title = updated.splashScreen.title;
      }
      if (updated.splashScreen.subtitle.isNotEmpty) {
        this.subtitle = updated.splashScreen.subtitle;
      }
      if (updated.splashScreen.quote.isNotEmpty) {
        this.quote = updated.splashScreen.quote;
      }
      this.since = updated.splashScreen.sinceYear;
      if (updated.splashScreen.image.isNotEmpty) {
        this.imageBase64 = updated.splashScreen.image;
      }
      imageScale = updated.splashScreen.imageScale;
      imageOffsetX = updated.splashScreen.imageOffsetX;
      imageOffsetY = updated.splashScreen.imageOffsetY;

      // Persist to preferences as a cache for offline fallback
      await PreferencesService.setString(_imageKey, this.imageBase64 ?? '');
      await PreferencesService.setString(_titleKey, this.title);
      await PreferencesService.setString(_subtitleKey, this.subtitle);
      await PreferencesService.setString(_sinceKey, this.since);
      await PreferencesService.setString(_quoteKey, this.quote);
      await PreferencesService.setString(
        _imageScaleKey,
        newImageScale.toString(),
      );
      await PreferencesService.setString(
        _imageOffsetXKey,
        newImageOffsetX.toString(),
      );
      await PreferencesService.setString(
        _imageOffsetYKey,
        newImageOffsetY.toString(),
      );

      notifyListeners();
      return true;
    } catch (error) {
      // Do not overwrite local cache if backend save fails
      debugPrint('Unable to save splash configuration (${error.runtimeType}).');
      return false;
    }
  }

  static double _parseFiniteDouble(String? value, double fallback) {
    final parsed = double.tryParse(value ?? '');
    return parsed == null || !parsed.isFinite ? fallback : parsed;
  }

  static double _finiteOr(double value, double fallback) =>
      value.isFinite ? value : fallback;
}
