import 'dart:convert';

import 'package:http/http.dart' as http;

import 'auth_headers.dart';
import '../config/api_config.dart';

class SocialUrlService {
  SocialUrlService({String? baseUrl}) : _baseUrl = baseUrl ?? _resolveBaseUrl();

  final String _baseUrl;

  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Uri get _facebookUri =>
      ApiConfig.requestUri(_baseUrl, '/api/social-url/facebook');
  Uri get _youtubeUri =>
      ApiConfig.requestUri(_baseUrl, '/api/social-url/youtube');
  Uri get _instagramUri =>
      ApiConfig.requestUri(_baseUrl, '/api/social-url/instagram');
  Uri get _whatsappUri =>
      ApiConfig.requestUri(_baseUrl, '/api/social-url/whatsapp');

  Future<String> getFacebookUrl() async {
    final response = await http
        .get(_facebookUri)
        .timeout(const Duration(seconds: 15));
    _check(response);
    final data = jsonDecode(response.body);
    return data is Map ? (data['url'] ?? '').toString().trim() : '';
  }

  Future<String> saveFacebookUrl(String url) async {
    final response = await http
        .post(
          _facebookUri,
          headers: await AuthHeaders.json(),
          body: jsonEncode({'url': url}),
        )
        .timeout(const Duration(seconds: 20));
    _check(response);
    final data = jsonDecode(response.body);
    return data is Map ? (data['url'] ?? '').toString().trim() : url;
  }

  Future<String> getYoutubeUrl() async {
    final response = await http
        .get(_youtubeUri)
        .timeout(const Duration(seconds: 15));
    _check(response);
    final data = jsonDecode(response.body);
    return data is Map ? (data['url'] ?? '').toString().trim() : '';
  }

  Future<String> saveYoutubeUrl(String url) async {
    final response = await http
        .post(
          _youtubeUri,
          headers: await AuthHeaders.json(),
          body: jsonEncode({'url': url}),
        )
        .timeout(const Duration(seconds: 20));
    _check(response);
    final data = jsonDecode(response.body);
    return data is Map ? (data['url'] ?? '').toString().trim() : url;
  }

  Future<String> getInstagramUrl() async {
    final response = await http
        .get(_instagramUri)
        .timeout(const Duration(seconds: 15));
    _check(response);
    final data = jsonDecode(response.body);
    return data is Map ? (data['url'] ?? '').toString().trim() : '';
  }

  Future<String> saveInstagramUrl(String url) async {
    final response = await http
        .post(
          _instagramUri,
          headers: await AuthHeaders.json(),
          body: jsonEncode({'url': url}),
        )
        .timeout(const Duration(seconds: 20));
    _check(response);
    final data = jsonDecode(response.body);
    return data is Map ? (data['url'] ?? '').toString().trim() : url;
  }

  Future<Map<String, String>> getWhatsappConfig() async {
    final response = await http
        .get(_whatsappUri)
        .timeout(const Duration(seconds: 15));
    _check(response);
    final data = jsonDecode(response.body);
    if (data is! Map) return const {'phoneNumber': '', 'text': ''};
    return {
      'phoneNumber': (data['phoneNumber'] ?? '').toString(),
      'text': (data['text'] ?? '').toString(),
    };
  }

  Future<void> saveWhatsappConfig({
    required String phoneNumber,
    required String text,
  }) async {
    final response = await http
        .post(
          _whatsappUri,
          headers: await AuthHeaders.json(),
          body: jsonEncode({'phoneNumber': phoneNumber, 'text': text}),
        )
        .timeout(const Duration(seconds: 20));
    _check(response);
  }

  void _check(http.Response response) {
    if (response.statusCode >= 200 && response.statusCode < 300) return;
    var message = 'Request failed (${response.statusCode}).';
    try {
      final data = jsonDecode(response.body);
      if (data is Map && data['message'] != null) {
        message = data['message'].toString();
      }
    } catch (_) {}
    throw Exception(message);
  }
}
