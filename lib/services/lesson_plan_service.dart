import 'dart:convert';
import 'package:http/http.dart' as http;
import '../models/lesson_plan.dart';
import 'group_service.dart';
import 'auth_headers.dart';
import '../config/api_config.dart';

class LessonPlanService {
  LessonPlanService({String? baseUrl})
    : _baseUrl = baseUrl ?? _resolveBaseUrl();
  final String _baseUrl;
  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Uri _uri(String groupId, [String? id]) {
    final path =
        '/api/groups/${Uri.encodeComponent(groupId)}/lesson-plans'
        '${id == null ? '' : '/${Uri.encodeComponent(id)}'}';
    return ApiConfig.requestUri(_baseUrl, path);
  }

  Future<List<LessonPlan>> getForGroup(String groupId) async {
    _requireGroupId(groupId);
    final uri = _uri(groupId);
    final response = await http
        .get(uri, headers: await AuthHeaders.bearer())
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      throw ApiException(
        response.statusCode,
        'Unable to load lesson plans.',
        uri.toString(),
      );
    }
    final data = jsonDecode(response.body) as List;
    return data
        .map((item) => LessonPlan.fromJson(Map<String, dynamic>.from(item)))
        .toList();
  }

  Future<List<LessonPlan>> getForDate(String groupId, DateTime date) async {
    _requireGroupId(groupId);
    final uri = ApiConfig.requestUri(
      _baseUrl,
      '/api/groups/${Uri.encodeComponent(groupId)}/lesson-plans?date=${date.toIso8601String().split('T')[0]}',
    );
    final response = await http
        .get(uri, headers: await AuthHeaders.bearer())
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      throw ApiException(
        response.statusCode,
        'Unable to load lesson plans for the date.',
        uri.toString(),
      );
    }
    final data = jsonDecode(response.body) as List;
    return data
        .map((item) => LessonPlan.fromJson(Map<String, dynamic>.from(item)))
        .toList();
  }

  Future<LessonPlan> save(String groupId, LessonPlan plan) async {
    _requireGroupId(groupId);
    final uri = _uri(groupId, plan.id.isEmpty ? null : plan.id);
    final response = plan.id.isEmpty
        ? await http.post(
            uri,
            headers: await AuthHeaders.json(),
            body: jsonEncode(plan.toJson()),
          )
        : await http.put(
            uri,
            headers: await AuthHeaders.json(),
            body: jsonEncode(plan.toJson()),
          );
    if (response.statusCode != (plan.id.isEmpty ? 201 : 200)) {
      throw ApiException(
        response.statusCode,
        _message(response.body),
        uri.toString(),
      );
    }
    return LessonPlan.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body)),
    );
  }

  Future<void> delete(String groupId, String id) async {
    _requireGroupId(groupId);
    final uri = _uri(groupId, id);
    final response = await http.delete(
      uri,
      headers: await AuthHeaders.bearer(),
    );
    if (response.statusCode != 204) {
      throw ApiException(
        response.statusCode,
        'Unable to delete lesson plan.',
        uri.toString(),
      );
    }
  }

  void _requireGroupId(String groupId) {
    if (groupId.trim().isEmpty) {
      throw ArgumentError.value(groupId, 'groupId', 'A group ID is required.');
    }
  }

  String _message(String body) {
    try {
      final value = jsonDecode(body);
      if (value is Map && value['message'] is String) {
        return value['message'] as String;
      }
    } catch (_) {}
    return 'Unable to save lesson plan.';
  }
}
