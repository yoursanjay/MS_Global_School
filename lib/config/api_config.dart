class ApiConfig {
  ApiConfig._();

  static const _productionBackendHost = 'ms-global-school.onrender.com';
  static const baseUrl = 'https://ms-global-school.onrender.com';
  static const serviceUnavailableMessage =
      'This service will be available soon.';

  static bool isDisabledBackendUrl(String url) {
    final uri = Uri.tryParse(url.trim());
    if (uri == null) return false;
    final host = uri.host.toLowerCase();
    if (host == _productionBackendHost && uri.scheme == 'https') return false;
    return host == 'localhost' ||
        host == '127.0.0.1' ||
        host == '::1' ||
        host == 'onrender.com' ||
        host.endsWith('.onrender.com');
  }

  static Uri requestUri(String baseUrl, String path) {
    final normalizedBaseUrl = baseUrl.trim();
    final baseUri = Uri.tryParse(normalizedBaseUrl);
    if (normalizedBaseUrl.isEmpty ||
        isDisabledBackendUrl(normalizedBaseUrl) ||
        baseUri == null ||
        !baseUri.hasScheme ||
        baseUri.host.isEmpty ||
        (baseUri.scheme != 'http' && baseUri.scheme != 'https')) {
      throw const BackendUnavailableException();
    }

    return Uri.parse('$normalizedBaseUrl$path');
  }

  static String normalizeResourceUrl(String url) {
    final normalized = url.trim();
    if (normalized.isEmpty) return normalized;

    if (RegExp(r'^/9j/[A-Za-z0-9+/=\r\n]+$').hasMatch(normalized)) {
      return normalized;
    }

    final uri = Uri.tryParse(normalized);
    if (uri == null) return normalized;
    if (isDisabledBackendUrl(normalized)) return '';

    if (uri.hasScheme &&
        uri.host.isNotEmpty &&
        (uri.path.startsWith('/api/') || uri.path.startsWith('/uploads/'))) {
      if (baseUrl.isEmpty) return '';

      final baseUri = Uri.parse(baseUrl);
      return baseUri
          .replace(
            path: uri.path,
            query: uri.hasQuery ? uri.query : null,
            fragment: uri.hasFragment ? uri.fragment : null,
          )
          .toString();
    }

    if (normalized.startsWith('/')) {
      if (baseUrl.isEmpty) return '';

      final baseUri = Uri.parse(baseUrl);
      return baseUri.resolve(normalized).toString();
    }

    if (uri.scheme == 'http') {
      return uri.replace(scheme: 'https').toString();
    }

    return normalized;
  }
}

class BackendUnavailableException implements Exception {
  const BackendUnavailableException();

  @override
  String toString() => ApiConfig.serviceUnavailableMessage;
}
