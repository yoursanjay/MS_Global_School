import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:school_app/services/main_page_info_repository.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('authenticated grade fetch preserves grade field presence', () async {
    SharedPreferences.setMockInitialValues({
      'auth_user_token': 'signed-in-token',
    });
    final client = MockClient((request) async {
      expect(request.method, 'GET');
      expect(request.url.path, '/api/mainpage-info');
      expect(request.headers['authorization'], 'Bearer signed-in-token');
      return http.Response(
        jsonEncode({
          'gradePage': {
            'grade10': {
              'students': [
                {'studentName': 'A Student', 'marks': '98'},
                {
                  'photo': '/9j/AAECAwQFBgcICQ==',
                  'studentName': 'JPEG Student',
                  'marks': '97',
                },
              ],
            },
          },
        }),
        200,
      );
    });

    final result = await MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: client,
    ).getAuthenticatedMainPageInfo();

    expect(result.hasGradePage, isTrue);
    expect(result.gradePage.grade10.students[0].studentName, 'A Student');
    expect(result.gradePage.grade10.students[1].photo, '/9j/AAECAwQFBgcICQ==');
  });

  test('authenticated grade fetch requires a token', () async {
    SharedPreferences.setMockInitialValues({});
    var requestSent = false;
    final repository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: MockClient((request) async {
        requestSent = true;
        return http.Response('{}', 200);
      }),
    );

    await expectLater(
      repository.getAuthenticatedMainPageInfo(),
      throwsStateError,
    );

    expect(requestSent, isFalse);
  });

  test('public achievements fetch does not require authentication', () async {
    SharedPreferences.setMockInitialValues({});
    final client = MockClient((request) async {
      expect(request.method, 'GET');
      expect(request.url.path, '/api/mainpage-info/achievements');
      expect(request.headers['authorization'], isNull);
      return http.Response(
        jsonEncode({
          'grade10': {
            'students': [
              {
                'photo':
                    'https://school-app-1uep.onrender.com/api/images/507f1f77bcf86cd799439011',
                'studentName': 'Approved Student',
                'marks': '98%',
                'imageFit': 'cover',
              },
            ],
          },
          'grade12': {'students': []},
          'sportsAchievements': [
            {
              'image': '',
              'studentName': 'Approved Athlete',
              'achievementDescription': 'Won a medal',
            },
          ],
        }),
        200,
      );
    });

    final result = await MainPageInfoRepository(
      baseUrl: 'https://backend.example.test',
      client: client,
    ).getPublicAchievements();

    expect(result.grade10.students.single.studentName, 'Approved Student');
    expect(result.grade10.students.single.photo, isEmpty);
    expect(result.grade12.students, isEmpty);
    expect(result.sportsAchievements.single.studentName, 'Approved Athlete');
  });

  test('grade update requires auth', () async {
    SharedPreferences.setMockInitialValues({});
    var requestSent = false;
    final repository = MainPageInfoRepository(
      baseUrl: 'https://school-app.example',
      client: MockClient((request) async {
        requestSent = true;
        return http.Response('{}', 200);
      }),
    );

    await expectLater(
      repository.updateGradePage({
        'grade10': {'students': []},
      }),
      throwsStateError,
    );

    expect(requestSent, isFalse);
  });

  test(
    'grade update sends admin auth and the existing grade page payload',
    () async {
      SharedPreferences.setMockInitialValues({
        'auth_user_token': 'admin-token',
      });
      final client = MockClient((request) async {
        expect(request.method, 'PUT');
        expect(request.url.path, '/api/mainpage-info/grades');
        expect(request.headers['authorization'], 'Bearer admin-token');
        expect(request.headers['content-type'], 'application/json');
        expect(jsonDecode(request.body), {
          'grade10': {'students': []},
        });
        return http.Response(
          jsonEncode({
            'gradePage': {
              'grade10': {'students': []},
            },
          }),
          200,
        );
      });

      final result =
          await MainPageInfoRepository(
            baseUrl: 'https://school-app.example',
            client: client,
          ).updateGradePage({
            'grade10': {'students': []},
          });

      expect(result.hasGradePage, isTrue);
    },
  );
}
