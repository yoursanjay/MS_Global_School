import 'dart:convert';
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:school_app/services/main_page_info_repository.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({
      'auth_user_token': 'backend-app-token',
    });
  });

  test('splash GET sends the stored bearer token', () async {
    final client = MockClient((request) async {
      expect(request.method, 'GET');
      expect(request.url.path, '/api/mainpage-info/splash');
      expect(request.headers['authorization'], 'Bearer backend-app-token');
      return http.Response(
        jsonEncode({
          'splashScreen': {'title': 'Welcome', 'sinceYear': '1987'},
        }),
        200,
      );
    });
    final repository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    );

    final result = await repository.getSplashScreen();

    expect(result.splashScreen.title, 'Welcome');
    expect(result.splashScreen.sinceYear, '1987');
  });

  test('splash PUT sends the stored bearer token and JSON payload', () async {
    final client = MockClient((request) async {
      expect(request.method, 'PUT');
      expect(request.url.path, '/api/mainpage-info/splash');
      expect(request.headers['authorization'], 'Bearer backend-app-token');
      expect(request.headers['content-type'], 'application/json');
      expect(jsonDecode(request.body), {'title': 'Updated'});
      return http.Response(
        jsonEncode({
          'splashScreen': {'title': 'Updated'},
        }),
        200,
      );
    });
    final repository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    );

    final result = await repository.updateSplashScreen({'title': 'Updated'});

    expect(result.splashScreen.title, 'Updated');
  });

  test('splash GET is not sent when the stored token is missing', () async {
    SharedPreferences.setMockInitialValues({});
    var requestSent = false;
    final repository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: MockClient((request) async {
        requestSent = true;
        return http.Response('{}', 200);
      }),
    );

    await expectLater(repository.getSplashScreen(), throwsStateError);

    expect(requestSent, isFalse);
  });

  test('splash PUT is not sent when the stored token is blank', () async {
    SharedPreferences.setMockInitialValues({'auth_user_token': '  '});
    var requestSent = false;
    final repository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: MockClient((request) async {
        requestSent = true;
        return http.Response('{}', 200);
      }),
    );

    await expectLater(
      repository.updateSplashScreen({'title': 'Updated'}),
      throwsStateError,
    );

    expect(requestSent, isFalse);
  });

  test('concurrent main-page reads share one in-flight request', () async {
    final responseCompleter = Completer<http.Response>();
    var requestCount = 0;
    final client = MockClient((request) {
      requestCount++;
      return responseCompleter.future;
    });
    final firstRepository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    );
    final secondRepository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    );

    final first = firstRepository.getMainPageInfo();
    final second = secondRepository.getMainPageInfo();
    await Future<void>.delayed(Duration.zero);

    expect(requestCount, 1);
    responseCompleter.complete(
      http.Response(
        jsonEncode({
          'schoolSettings': {'schoolName': 'MMHS'},
        }),
        200,
      ),
    );
    final results = await Future.wait([first, second]);

    expect(results.map((result) => result.schoolSettings.schoolName), [
      'MMHS',
      'MMHS',
    ]);
  });

  test('main-page requests are not shared across auth tokens', () async {
    final authorizationHeaders = <String>[];
    final firstRequestStarted = Completer<void>();
    final client = MockClient((request) async {
      authorizationHeaders.add(request.headers['authorization'] ?? '');
      if (authorizationHeaders.length == 1) firstRequestStarted.complete();
      await Future<void>.delayed(const Duration(milliseconds: 10));
      return http.Response('{}', 200);
    });
    final firstRepository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    );

    final first = firstRepository.getMainPageInfo();
    await firstRequestStarted.future;
    final preferences = await SharedPreferences.getInstance();
    await preferences.setString('auth_user_token', 'another-backend-token');
    final secondRepository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    );
    final second = secondRepository.getMainPageInfo();
    await Future.wait([first, second]);

    expect(
      authorizationHeaders,
      containsAll(['Bearer backend-app-token', 'Bearer another-backend-token']),
    );
    expect(authorizationHeaders, hasLength(2));
  });
}
