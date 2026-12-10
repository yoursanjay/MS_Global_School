import 'dart:convert';
import 'package:http/http.dart' as http;
import '../models/class_timetable.dart';
import 'group_service.dart';
import 'auth_headers.dart';
import '../config/api_config.dart';

class ClassTimetableService {
  ClassTimetableService({String? baseUrl})
    : _baseUrl = baseUrl ?? _resolveBaseUrl();
  final String _baseUrl;
  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Uri _uri(String groupId, [String? id]) {
    final path =
        '/api/groups/${Uri.encodeComponent(groupId)}/class-timetable'
        '${id == null ? '' : '/${Uri.encodeComponent(id)}'}';
    return ApiConfig.requestUri(_baseUrl, path);
  }

  Future<List<ClassTimetableEntry>> getForGroup(String groupId) async {
    final uri = _uri(groupId);
    final response = await http
        .get(uri, headers: await AuthHeaders.bearer())
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      throw ApiException(
        response.statusCode,
        'Unable to load class timetable.',
        uri.toString(),
      );
    }
    final data = jsonDecode(response.body) as List;
    return data
        .map(
          (item) =>
              ClassTimetableEntry.fromJson(Map<String, dynamic>.from(item)),
        )
        .toList();
  }

  Future<ClassTimetableEntry> save(
    String groupId,
    ClassTimetableEntry entry,
  ) async {
    final uri = _uri(groupId, entry.id.isEmpty ? null : entry.id);
    final response = entry.id.isEmpty
        ? await http.post(
            uri,
            headers: await AuthHeaders.json(),
            body: jsonEncode(entry.toJson()),
          )
        : await http.put(
            uri,
            headers: await AuthHeaders.json(),
            body: jsonEncode(entry.toJson()),
          );
    if (response.statusCode != (entry.id.isEmpty ? 201 : 200)) {
      throw ApiException(
        response.statusCode,
        _message(response.body),
        uri.toString(),
      );
    }
    return ClassTimetableEntry.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body)),
    );
  }

  Future<void> delete(String groupId, String id) async {
    final uri = _uri(groupId, id);
    final response = await http.delete(
      uri,
      headers: await AuthHeaders.bearer(),
    );
    if (response.statusCode != 204) {
      throw ApiException(
        response.statusCode,
        'Unable to delete timetable entry.',
        uri.toString(),
      );
    }
  }

  String _message(String body) {
    try {
      final value = jsonDecode(body);
      if (value is Map && value['message'] is String) {
        return value['message'] as String;
      }
    } catch (_) {}
    return 'Unable to save class timetable.';
  }
}
