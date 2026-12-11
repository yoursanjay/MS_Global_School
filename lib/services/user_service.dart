import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../models/user.dart';
import 'auth_headers.dart';
import '../config/api_config.dart';

class UserService {
  UserService({String? baseUrl}) : _baseUrl = baseUrl ?? _resolveBaseUrl();

  final String _baseUrl;

  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Uri _uri(String path) {
    final uri = ApiConfig.requestUri(_baseUrl, path);
    if (kReleaseMode && uri.scheme != 'https') {
      throw StateError('Release API requests must use HTTPS.');
    }
    return uri;
  }

  Future<List<User>> getUsers({String? role}) async {
    final uri = role == null
        ? _uri('/api/users')
        : _uri('/api/users?role=$role');
    final resp = await http
        .get(uri, headers: await AuthHeaders.bearer())
        .timeout(const Duration(seconds: 15));
    if (resp.statusCode != 200) {
      throw Exception('Failed to load users: ${resp.statusCode}');
    }
    final payload = jsonDecode(resp.body) as List<dynamic>;
    return payload
        .map((e) => User.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
  }

  Future<User> createUser({
    required String userId,
    required String email,
    required String password,
    required String role,
  }) async {
    final uri = _uri('/api/users');
    final resp = await http
        .post(
          uri,
          headers: await AuthHeaders.json(),
          body: jsonEncode({
            'userId': userId,
            'email': email,
            'password': password,
            'role': role,
          }),
        )
        .timeout(const Duration(seconds: 20));

    if (resp.statusCode != 201) {
      // Try to produce a clearer error message when the server returns HTML or non-JSON.
      final contentType = resp.headers['content-type'] ?? '';
      String bodySnippet = '';
      try {
        if (contentType.contains('application/json')) {
          final decoded = jsonDecode(resp.body);
          bodySnippet = jsonEncode(decoded);
        } else {
          bodySnippet = resp.body.length > 300
              ? '${resp.body.substring(0, 300)}...'
              : resp.body;
        }
      } catch (_) {
        bodySnippet = resp.body.length > 300
            ? '${resp.body.substring(0, 300)}...'
            : resp.body;
      }

      // If the response is JSON and contains a message, surface it via ApiException.
      if (contentType.contains('application/json')) {
        try {
          final decoded = jsonDecode(resp.body) as Map<String, dynamic>;
          final msg = decoded['message']?.toString() ?? bodySnippet;
          throw ApiException(resp.statusCode, msg, uri.toString());
        } catch (_) {
          throw ApiException(resp.statusCode, bodySnippet, uri.toString());
        }
      }

      throw ApiException(resp.statusCode, bodySnippet, uri.toString());
    }

    final payload = jsonDecode(resp.body) as Map<String, dynamic>;
    return User.fromJson(payload);
  }

  Future<User> login({
    required String identifier,
    required String password,
  }) async {
    final uri = _uri('/api/login');
    final resp = await http
        .post(
          uri,
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({'identifier': identifier, 'password': password}),
        )
        .timeout(const Duration(seconds: 15));

    if (resp.statusCode == 401) {
      throw ApiException(
        resp.statusCode,
        'Invalid email or password',
        uri.toString(),
      );
    }
    if (resp.statusCode >= 500) {
      throw ApiException(
        resp.statusCode,
        'Sign-in service is temporarily unavailable. Please try again later.',
        uri.toString(),
      );
    }
    if (resp.statusCode != 200) {
      throw ApiException(
        resp.statusCode,
        'Unable to sign in. Please contact the school administrator.',
        uri.toString(),
      );
    }

    final payload = jsonDecode(resp.body) as Map<String, dynamic>;
    // Support either {user: {...}} or direct user object
    final userPayload = Map<String, dynamic>.from(
      (payload['user'] ?? payload) as Map,
    );
    userPayload['token'] = payload['token'];
    return User.fromJson(userPayload);
  }

  Future<Map<String, dynamic>> checkEmailAuthorization({
    required String email,
    String? firebaseIdToken,
    String? appToken,
  }) async {
    final normalized = email.trim();
    if (normalized.isEmpty) {
      throw const FormatException(
        'Email is required for backend authorization.',
      );
    }

    final uri = _uri('/api/auth/check-email');
    final headers = <String, String>{'Content-Type': 'application/json'};
    if (firebaseIdToken != null && firebaseIdToken.isNotEmpty) {
      headers['Authorization'] = 'Bearer $firebaseIdToken';
    }
    if ((headers['Authorization'] ?? '').isEmpty &&
        appToken != null &&
        appToken.isNotEmpty) {
      headers['Authorization'] = 'Bearer $appToken';
    }

    final resp = await http
        .post(uri, headers: headers, body: jsonEncode({'email': normalized}))
        .timeout(const Duration(seconds: 20));

    final payload = jsonDecode(resp.body) as Map<String, dynamic>;
    if (resp.statusCode != 200) {
      throw ApiException(
        resp.statusCode,
        (payload['message'] ?? 'Authorization check failed.').toString(),
        uri.toString(),
      );
    }

    return payload;
  }

  Future<User?> getUserByEmail(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return null;

    final users = await getUsers();
    return users.cast<User?>().firstWhere(
      (user) => user != null && user.email.toLowerCase() == normalized,
      orElse: () => null,
    );
  }

  Future<User> getUserById(String id) async {
    final resp = await http
        .get(
          _uri('/api/users/${Uri.encodeComponent(id)}'),
          headers: await AuthHeaders.bearer(),
        )
        .timeout(const Duration(seconds: 10));
    if (resp.statusCode != 200) {
      throw Exception('Failed to load user: ${resp.body}');
    }
    final payload = jsonDecode(resp.body) as Map<String, dynamic>;
    return User.fromJson(payload);
  }

  Future<User> setPasswordChangeRequired(
    String id, {
    required bool mustChangePassword,
  }) async {
    final resp = await http
        .patch(
          _uri(
            '/api/users/${Uri.encodeComponent(id)}/password-change-required',
          ),
          headers: await AuthHeaders.requiredJson(),
          body: jsonEncode({'mustChangePassword': mustChangePassword}),
        )
        .timeout(const Duration(seconds: 15));
    if (resp.statusCode != 200) {
      throw Exception(
        'Failed to update password-change requirement: ${resp.body}',
      );
    }

    final payload = jsonDecode(resp.body) as Map<String, dynamic>;
    if (payload['mustChangePassword'] is! bool) {
      throw const FormatException(
        'Password-change requirement response is invalid.',
      );
    }
    return User.fromJson(payload);
  }

  Future<User> updateUser(
    String id, {
    String? email,
    String? password,
    String? currentPassword,
    String? role,
  }) async {
    final body = <String, dynamic>{};
    if (email != null) body['email'] = email;
    if (password != null && password.isNotEmpty) body['password'] = password;
    if (currentPassword != null && currentPassword.isNotEmpty) {
      body['currentPassword'] = currentPassword;
    }
    if (role != null && role.isNotEmpty) body['role'] = role;
    final resp = await http
        .put(
          _uri('/api/users/${Uri.encodeComponent(id)}'),
          headers: await AuthHeaders.json(),
          body: jsonEncode(body),
        )
        .timeout(const Duration(seconds: 15));

    if (resp.statusCode != 200) {
      throw Exception('Failed to update user: ${resp.body}');
    }
    final payload = jsonDecode(resp.body) as Map<String, dynamic>;
    return User.fromJson(payload);
  }

  Future<void> deleteUser(String id) async {
    final resp = await http
        .delete(
          _uri('/api/users/${Uri.encodeComponent(id)}'),
          headers: await AuthHeaders.bearer(),
        )
        .timeout(const Duration(seconds: 10));
    if (resp.statusCode != 200) {
      throw Exception('Failed to delete user: ${resp.body}');
    }
  }
}

class ApiException implements Exception {
  final int statusCode;
  final String message;
  final String uri;

  ApiException(this.statusCode, this.message, this.uri);

  @override
  String toString() => 'ApiException: $statusCode $message at $uri';
}
