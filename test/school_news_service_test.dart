import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:school_app/services/school_news_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({
      'auth_user_token': 'backend-app-token',
    });
  });

  test(
    'published news request authenticates and parses the list response',
    () async {
      final service = SchoolNewsService(
        baseUrl: 'https://school-app.example',
        client: MockClient((request) async {
          expect(request.url.path, '/api/schoolnews');
          expect(request.url.queryParameters['published'], 'true');
          expect(request.headers['authorization'], 'Bearer backend-app-token');
          return http.Response(
            jsonEncode([
              {
                '_id': 'news-1',
                'title': 'Annual day',
                'news': 'Annual day details',
                'isPublished': true,
              },
            ]),
            200,
          );
        }),
      );

      final news = await service.getSchoolNews(onlyPublished: true);

      expect(news, hasLength(1));
      expect(news.single.id, 'news-1');
      expect(news.single.title, 'Annual day');
    },
  );

  test('permanent authorization errors are not retried', () async {
    var requestCount = 0;
    final service = SchoolNewsService(
      baseUrl: 'https://school-app.example',
      client: MockClient((request) async {
        requestCount++;
        return http.Response('{"message":"Unauthorized"}', 401);
      }),
    );

    await expectLater(
      service.getSchoolNews(onlyPublished: true),
      throwsA(isA<Exception>()),
    );

    expect(requestCount, 1);
  });

  test('temporary server errors retry and recover', () async {
    var requestCount = 0;
    final service = SchoolNewsService(
      baseUrl: 'https://school-app.example',
      client: MockClient((request) async {
        requestCount++;
        return requestCount == 1
            ? http.Response('{"message":"Unavailable"}', 503)
            : http.Response('[]', 200);
      }),
    );

    final news = await service.getSchoolNews(onlyPublished: true);

    expect(news, isEmpty);
    expect(requestCount, 2);
  });
}
