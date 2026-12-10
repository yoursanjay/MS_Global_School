import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:school_app/config/api_config.dart';
import 'package:school_app/screens/achievements/achievements_screen.dart';
import 'package:school_app/services/main_page_info_repository.dart';
import 'package:school_app/services/school_config_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  SchoolConfigService createService(http.Client client) => SchoolConfigService(
    repository: MainPageInfoRepository(
      baseUrl: ApiConfig.baseUrl,
      client: client,
    ),
  );

  Widget buildScreen(SchoolConfigService service) =>
      ChangeNotifierProvider<SchoolConfigService>.value(
        value: service,
        child: const MaterialApp(home: AchievementsScreen()),
      );

  testWidgets('loads public achievement categories without authorization', (
    tester,
  ) async {
    var sawPublicRequest = false;
    var publicPath = '';
    String? authorizationHeader;
    final service = createService(
      MockClient((request) async {
        if (request.url.path == '/api/mainpage-info') {
          return http.Response('{}', 200);
        }
        sawPublicRequest = true;
        publicPath = request.url.path;
        authorizationHeader = request.headers['authorization'];
        return http.Response(
          jsonEncode({
            'grade10': {
              'students': [
                {'studentName': 'Grade X Record', 'marks': '95%'},
              ],
            },
            'grade12': {
              'students': [
                {'studentName': 'Grade XII Record', 'marks': '96%'},
              ],
            },
            'sportsAchievements': [
              {
                'studentName': 'Sports Record',
                'achievementDescription': 'Won a medal',
              },
            ],
          }),
          200,
        );
      }),
    );
    addTearDown(service.dispose);

    await tester.pumpWidget(buildScreen(service));
    await tester.pumpAndSettle();

    expect(sawPublicRequest, isTrue);
    expect(publicPath, '/api/mainpage-info/achievements');
    expect(authorizationHeader, isNull);
    expect(find.text('Grade X Record'), findsOneWidget);
    expect(find.text('Grade XII Record'), findsOneWidget);
    expect(find.text('Sports Record'), findsOneWidget);
    expect(find.text('Won a medal'), findsOneWidget);
    expect(find.text('Sign in to view student achievements.'), findsNothing);
  });

  testWidgets('shows loading and empty states for public categories', (
    tester,
  ) async {
    final achievements = Completer<http.Response>();
    final service = createService(
      MockClient((request) async {
        if (request.url.path == '/api/mainpage-info') {
          return http.Response('{}', 200);
        }
        return achievements.future;
      }),
    );
    addTearDown(service.dispose);

    await tester.pumpWidget(buildScreen(service));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byType(CircularProgressIndicator), findsOneWidget);

    achievements.complete(
      http.Response(
        jsonEncode({
          'grade10': {'students': []},
          'grade12': {'students': []},
          'sportsAchievements': [],
        }),
        200,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('No Grade X toppers added yet.'), findsOneWidget);
    expect(find.text('No Grade XII toppers added yet.'), findsOneWidget);
    expect(find.text('No sports achievements added yet.'), findsOneWidget);
    expect(find.text('Retry'), findsNothing);
  });

  testWidgets('shows retry after a public API failure', (tester) async {
    var achievementRequests = 0;
    final service = createService(
      MockClient((request) async {
        if (request.url.path == '/api/mainpage-info') {
          return http.Response('{}', 200);
        }
        achievementRequests++;
        if (achievementRequests == 1) return http.Response('{}', 400);
        return http.Response(
          jsonEncode({
            'grade10': {
              'students': [
                {'studentName': 'Recovered Record', 'marks': '97%'},
              ],
            },
            'grade12': {'students': []},
            'sportsAchievements': [],
          }),
          200,
        );
      }),
    );
    addTearDown(service.dispose);

    await tester.pumpWidget(buildScreen(service));
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Unable to load achievements. Check your connection and try again.',
      ),
      findsOneWidget,
    );

    await tester.tap(find.widgetWithText(TextButton, 'Retry'));
    await tester.pumpAndSettle();

    expect(achievementRequests, 2);
    expect(find.text('Recovered Record'), findsOneWidget);
    expect(find.text('Retry'), findsNothing);
  });
}
