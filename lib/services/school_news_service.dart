import 'dart:convert';

import 'package:http/http.dart' as http;

import '../models/school_news.dart';
import '../config/api_config.dart';
import 'api_http_client.dart';
import 'auth_headers.dart';

class SchoolNewsService {
  SchoolNewsService({String? baseUrl, http.Client? client})
    : _baseUrl = baseUrl ?? _resolveBaseUrl(),
      _client = client ?? ApiHttpClient.shared;

  final String _baseUrl;
  final http.Client _client;

  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Uri _uri(String path) => ApiConfig.requestUri(_baseUrl, path);

  Future<List<SchoolNews>> getSchoolNews({bool onlyPublished = false}) async {
    final path = onlyPublished
        ? '/api/schoolnews?published=true'
        : '/api/schoolnews';
    final response = await ApiHttpClient.get(
      _uri(path),
      client: _client,
      headers: await AuthHeaders.requiredBearer(),
    );
    if (response.statusCode != 200) {
      throw Exception(_messageBody(response.statusCode, response.body));
    }

    final decoded = jsonDecode(response.body);
    if (decoded is! List) {
      throw const FormatException('Invalid school news payload');
    }
    return decoded
        .map((item) => SchoolNews.fromJson(Map<String, dynamic>.from(item)))
        .toList();
  }

  Future<SchoolNews?> getSchoolNewsById(String id) async {
    final response = await ApiHttpClient.get(
      _uri('/api/schoolnews/${Uri.encodeComponent(id)}'),
      client: _client,
      headers: await AuthHeaders.requiredBearer(),
    );
    if (response.statusCode == 404) return null;
    if (response.statusCode != 200) {
      throw Exception(_messageBody(response.statusCode, response.body));
    }

    return SchoolNews.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body)),
    );
  }

  Future<SchoolNews> create(SchoolNews item) async {
    final response = await _client
        .post(
          _uri('/api/schoolnews'),
          headers: await AuthHeaders.requiredJson(),
          body: jsonEncode({
            'title': item.title,
            'date': item.date?.toIso8601String(),
            'news': item.news,
            'isPublished': item.isPublished,
          }),
        )
        .timeout(ApiHttpClient.requestTimeout);

    if (response.statusCode != 200 && response.statusCode != 201) {
      throw Exception(_messageBody(response.statusCode, response.body));
    }

    return SchoolNews.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body)),
    );
  }

  Future<SchoolNews> update(String id, SchoolNews item) async {
    final response = await _client
        .put(
          _uri('/api/schoolnews/${Uri.encodeComponent(id)}'),
          headers: await AuthHeaders.requiredJson(),
          body: jsonEncode({
            'title': item.title,
            'date': item.date?.toIso8601String(),
            'news': item.news,
            'isPublished': item.isPublished,
          }),
        )
        .timeout(ApiHttpClient.requestTimeout);

    if (response.statusCode != 200) {
      throw Exception(_messageBody(response.statusCode, response.body));
    }

    return SchoolNews.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body)),
    );
  }

  Future<void> delete(String id) async {
    final response = await _client
        .delete(
          _uri('/api/schoolnews/${Uri.encodeComponent(id)}'),
          headers: await AuthHeaders.requiredBearer(),
        )
        .timeout(ApiHttpClient.requestTimeout);

    if (response.statusCode != 200 && response.statusCode != 204) {
      throw Exception(_messageBody(response.statusCode, response.body));
    }
  }

  Future<SchoolNews> publish(String id, {required bool published}) async {
    final response = await _client
        .patch(
          _uri('/api/schoolnews/${Uri.encodeComponent(id)}/publish'),
          headers: await AuthHeaders.requiredJson(),
          body: jsonEncode({'isPublished': published}),
        )
        .timeout(ApiHttpClient.requestTimeout);

    if (response.statusCode != 200) {
      throw Exception(_messageBody(response.statusCode, response.body));
    }

    return SchoolNews.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body)),
    );
  }

  String _messageBody(int statusCode, String body) {
    try {
      final value = jsonDecode(body);
      if (value is Map && value['message'] != null) {
        return value['message'].toString();
      }
    } catch (_) {}
    return 'Request failed ($statusCode).';
  }
}
