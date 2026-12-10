import 'dart:convert';

import 'package:http/http.dart' as http;

import '../models/gate_register.dart';
import 'auth_headers.dart';
import '../config/api_config.dart';

class GateRegisterService {
  GateRegisterService({String? baseUrl})
    : _baseUrl = baseUrl ?? _resolveBaseUrl();

  final String _baseUrl;

  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Uri _uri(String path) => ApiConfig.requestUri(_baseUrl, path);

  Future<List<GateRegister>> getAll({String? personType}) async {
    final query = personType == null
        ? ''
        : '?personType=${Uri.encodeQueryComponent(personType)}';
    final response = await http
        .get(
          _uri('/api/gate-register$query'),
          headers: await AuthHeaders.bearer(),
        )
        .timeout(const Duration(seconds: 20));
    if (response.statusCode != 200) throw Exception(_message(response));
    final decoded = jsonDecode(response.body);
    final values = decoded is Map ? decoded['data'] : decoded;
    if (values is! List) return const [];
    return values
        .map(
          (item) =>
              GateRegister.fromJson(Map<String, dynamic>.from(item as Map)),
        )
        .toList();
  }

  Future<GateRegister> save(GateRegister record) async {
    final editing = record.id != null && record.id!.isNotEmpty;
    final response =
        await (editing
                ? http.put(
                    _uri(
                      '/api/gate-register/${Uri.encodeComponent(record.id!)}',
                    ),
                    headers: await AuthHeaders.json(),
                    body: jsonEncode(record.toJson()),
                  )
                : http.post(
                    _uri('/api/gate-register'),
                    headers: await AuthHeaders.json(),
                    body: jsonEncode(record.toJson()),
                  ))
            .timeout(const Duration(seconds: 20));
    if (response.statusCode != 200 && response.statusCode != 201) {
      throw Exception(_message(response));
    }
    return GateRegister.fromJson(
      Map<String, dynamic>.from(jsonDecode(response.body) as Map),
    );
  }

  Future<void> delete(String id) async {
    final response = await http
        .delete(
          _uri('/api/gate-register/${Uri.encodeComponent(id)}'),
          headers: await AuthHeaders.bearer(),
        )
        .timeout(const Duration(seconds: 20));
    if (response.statusCode != 200) throw Exception(_message(response));
  }

  String _message(http.Response response) {
    try {
      final body = jsonDecode(response.body);
      if (body is Map && body['message'] != null) {
        return body['message'].toString();
      }
    } catch (_) {}
    return 'Gate register request failed (${response.statusCode}).';
  }
}
