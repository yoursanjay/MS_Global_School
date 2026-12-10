import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:school_app/config/api_config.dart';
import 'package:school_app/services/main_page_info_repository.dart';

void main() {
  group('ApiConfig', () {
    test('does not configure an old custom backend by default', () {
      expect(ApiConfig.baseUrl, isEmpty);
      expect(
        () => ApiConfig.requestUri(ApiConfig.baseUrl, '/api/mainpage-info'),
        throwsA(
          isA<BackendUnavailableException>().having(
            (error) => error.toString(),
            'message',
            'This service will be available soon.',
          ),
        ),
      );
    });

    test('does not resolve old backend resource URLs', () {
      expect(ApiConfig.normalizeResourceUrl('/api/images/poster'), isEmpty);
      expect(
        ApiConfig.normalizeResourceUrl(
          'https://school-app-1uep.onrender.com/api/images/poster',
        ),
        isEmpty,
      );
      expect(
        ApiConfig.normalizeResourceUrl('https://cdn.example.com/poster.jpg'),
        'https://cdn.example.com/poster.jpg',
      );
    });

    test('preserves raw Base64 JPEG values that begin with /9j/', () {
      const jpegBase64 = '/9j/AAECAwQFBgcICQ==';

      expect(ApiConfig.normalizeResourceUrl(jpegBase64), jpegBase64);
    });

    test('allows explicit non-Render test endpoints', () {
      expect(
        ApiConfig.requestUri('https://backend.example.test', '/api/health'),
        Uri.parse('https://backend.example.test/api/health'),
      );
    });

    test('does not send API requests when the backend is disabled', () async {
      var requestSent = false;
      final repository = MainPageInfoRepository(
        client: MockClient((request) async {
          requestSent = true;
          return http.Response('{}', 200);
        }),
      );

      await expectLater(
        repository.getPublicAchievements(),
        throwsA(isA<BackendUnavailableException>()),
      );

      expect(requestSent, isFalse);
    });
  });
}
