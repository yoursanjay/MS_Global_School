import 'dart:convert';

import 'package:http/http.dart' as http;

import '../models/campaign_performance.dart';
import 'auth_headers.dart';
import '../config/api_config.dart';

class CampaignPerformanceService {
  CampaignPerformanceService({String? baseUrl})
    : _baseUrl = baseUrl ?? _resolveBaseUrl();

  final String _baseUrl;

  static String _resolveBaseUrl() => ApiConfig.baseUrl;

  Future<CampaignPerformance> getPerformance() async {
    final response = await http
        .get(
          ApiConfig.requestUri(_baseUrl, '/api/campaign-performance'),
          headers: await AuthHeaders.bearer(),
        )
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      throw Exception('Unable to load class performance.');
    }
    final payload = jsonDecode(response.body);
    final data = payload is Map ? payload['data'] : payload;
    if (data is! Map) throw Exception('Invalid performance response.');
    return CampaignPerformance.fromJson(Map<String, dynamic>.from(data));
  }
}
