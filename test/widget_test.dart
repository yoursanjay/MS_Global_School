// This is a basic Flutter widget test.
//
// To perform an interaction with a widget in your test, use the WidgetTester
// utility in the flutter_test package. For example, you can send tap and scroll
// gestures. You can also use WidgetTester to find child widgets in the widget
// tree, read text, and verify that the values of widget properties are correct.

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';

import 'package:school_app/app.dart';
import 'package:school_app/config/api_config.dart';
import 'package:school_app/generated/l10n/app_localizations.dart';
import 'package:school_app/models/group.dart';
import 'package:school_app/models/language_option.dart';
import 'package:school_app/models/management_member.dart';
import 'package:school_app/models/news_item.dart';
import 'package:school_app/models/staff_handbook.dart';
import 'package:school_app/models/topper_entry.dart';
import 'package:school_app/models/user.dart';
import 'package:school_app/routes/app_routes.dart';
import 'package:school_app/screens/achievements/achievements_screen.dart';
import 'package:school_app/screens/admin/group_info_edit_page.dart';
import 'package:school_app/screens/admin/admin_create_id_screen.dart';
import 'package:school_app/screens/admin/grade_content_management_screen.dart';
import 'package:school_app/screens/admin/school_content_management.dart';
import 'package:school_app/screens/admin/student_management_page.dart';
import 'package:school_app/screens/admin/update_user_screen.dart';
import 'package:school_app/screens/home/home_screen.dart';
import 'package:school_app/screens/login/create_account_screen.dart';
import 'package:school_app/screens/login/forgot_password_screen.dart';
import 'package:school_app/screens/login/login_screen.dart';
import 'package:school_app/screens/language/language_selection_screen.dart';
import 'package:school_app/screens/school/school_screen.dart';
import 'package:school_app/screens/staff/staff_handbook_page.dart';
import 'package:school_app/screens/student/student_info_screen.dart';
import 'package:school_app/services/app_state.dart';
import 'package:school_app/services/main_page_info_repository.dart';
import 'package:school_app/services/school_config_service.dart';
import 'package:school_app/services/staff_handbook_service.dart';
import 'package:school_app/services/student_service.dart';
import 'package:school_app/services/user_service.dart';
import 'package:school_app/theme/app_text_styles.dart';
import 'package:school_app/widgets/appbar/custom_app_bar.dart';
import 'package:school_app/widgets/cards/important_news_marquee.dart';
import 'package:school_app/widgets/cards/staff_profile_card.dart';
import 'package:school_app/widgets/important_news_ticker.dart';
import 'package:school_app/widgets/navigation/app_bottom_navigation.dart';
import 'package:shared_preferences/shared_preferences.dart';

Widget _withSchoolConfig(Widget child, {SchoolConfigService? config}) {
  return ChangeNotifierProvider(
    create: (_) => config ?? SchoolConfigService(),
    child: MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: child,
    ),
  );
}

Widget _withAppLocalizations(Widget child) => MaterialApp(
  localizationsDelegates: AppLocalizations.localizationsDelegates,
  supportedLocales: AppLocalizations.supportedLocales,
  home: child,
);

class _TestSchoolConfigService extends SchoolConfigService {
  _TestSchoolConfigService({this.includeGradeContent = false});

  final bool includeGradeContent;

  @override
  Future<void> refreshGradePage() async {
    if (includeGradeContent) {
      gradeXTopper = [
        TopperEntry(
          photoBase64: '',
          studentName: 'Visible Admin Student',
          marks: '98%',
        ),
      ];
    }
  }
}

class _HomeContentTestSchoolConfigService extends SchoolConfigService {
  _HomeContentTestSchoolConfigService(List<ManagementMember> content) {
    homeContent = content;
  }
}

class _FailingTestSchoolConfigService extends SchoolConfigService {
  _FailingTestSchoolConfigService() {
    gradeXTopper = [
      TopperEntry(
        photoBase64: '',
        studentName: 'Previously Cached Student',
        marks: '91%',
      ),
    ];
  }

  @override
  Future<void> refreshGradePage() async {
    throw StateError('admin access unavailable');
  }
}

class _MainPageInfoResponseService extends SchoolConfigService {
  _MainPageInfoResponseService(
    Map<String, dynamic> response, {
    http.Client? client,
  }) : super(
         repository: MainPageInfoRepository(
           baseUrl: ApiConfig.baseUrl,
           client:
               client ??
               MockClient((request) async {
                 if (request.url.path == '/api/mainpage-info/achievements') {
                   return http.Response(
                     jsonEncode(response['gradePage'] ?? {}),
                     200,
                   );
                 }
                 return http.Response(jsonEncode(response), 200);
               }),
         ),
       );
}

class _TestStudentService extends StudentService {
  @override
  Future<List<StudentRecord>> getStudents() async => [];

  @override
  Future<String> getNextStudentId() async => 'STU0001';

  @override
  Future<StudentRecord> createStudent(StudentRecord student) async => student;
}

class _PasswordRequirementTestUserService extends UserService {
  _PasswordRequirementTestUserService({required this.role});

  final String role;
  bool mustChangePassword = false;
  String? updatedUserId;

  @override
  Future<User> getUserById(String id) async => User(
    id: id,
    userId: 'fixture-user',
    email: 'fixture@example.test',
    role: role,
    mustChangePassword: mustChangePassword,
  );

  @override
  Future<User> setPasswordChangeRequired(
    String id, {
    required bool mustChangePassword,
  }) async {
    updatedUserId = id;
    this.mustChangePassword = mustChangePassword;
    return getUserById(id);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('SchoolApp builds', (WidgetTester tester) async {
    await tester.pumpWidget(const SchoolApp());
    await tester.pump(const Duration(seconds: 4));
    expect(find.byType(SchoolApp), findsOneWidget);
  });

  testWidgets('AchievementsScreen renders empty public categories', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _withSchoolConfig(
        const AchievementsScreen(),
        config: _MainPageInfoResponseService({
          'gradePage': {
            'grade10': {'students': []},
            'grade12': {'students': []},
            'sportsAchievements': [],
          },
        }),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Grade X'), findsOneWidget);
    expect(find.text('Grade XII'), findsOneWidget);
    expect(find.text('Sports Achievements'), findsOneWidget);
    expect(find.text('No Grade X toppers added yet.'), findsOneWidget);
    expect(find.text('No Grade XII toppers added yet.'), findsOneWidget);
    expect(find.text('No sports achievements added yet.'), findsOneWidget);
    expect(find.text('Sign in to view student achievements.'), findsNothing);
  });

  testWidgets('AchievementsScreen displays records returned by the API', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _withSchoolConfig(
        const AchievementsScreen(),
        config: _MainPageInfoResponseService({
          'gradePage': {
            'grade10': {
              'students': [
                {'studentName': 'Grade X Student', 'marks': '95%'},
              ],
            },
            'grade12': {
              'students': [
                {'studentName': 'Grade XII Student', 'marks': '96%'},
              ],
            },
            'sportsAchievements': [
              {
                'studentName': 'Sports Student',
                'achievementDescription': 'Won a medal',
              },
            ],
          },
        }),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Grade X Student'), findsOneWidget);
    expect(find.text('Grade XII Student'), findsOneWidget);
    expect(find.text('Sports Student'), findsOneWidget);
    expect(find.text('Won a medal'), findsOneWidget);
    expect(find.text('No Grade X toppers added yet.'), findsNothing);
    expect(find.text('No Grade XII toppers added yet.'), findsNothing);
    expect(find.text('No sports achievements added yet.'), findsNothing);
  });

  testWidgets(
    'AchievementsScreen shows empty states only for an empty grade page',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        _withSchoolConfig(
          const AchievementsScreen(),
          config: _MainPageInfoResponseService({
            'gradePage': {
              'grade10': {'students': []},
              'grade12': {'students': []},
              'sportsAchievements': [],
            },
          }),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('No Grade X toppers added yet.'), findsOneWidget);
      expect(find.text('No Grade XII toppers added yet.'), findsOneWidget);
      expect(find.text('No sports achievements added yet.'), findsOneWidget);
      expect(
        find.text('Grade achievement data is currently unavailable.'),
        findsNothing,
      );
    },
  );

  testWidgets('Retry reloads public grade data without authentication', (
    WidgetTester tester,
  ) async {
    var requestCount = 0;
    var requestPath = '';
    var authorizationHeader = '';
    final service = _MainPageInfoResponseService(
      {},
      client: MockClient((request) async {
        requestPath = request.url.path;
        authorizationHeader = request.headers['authorization'] ?? '';
        if (requestPath != '/api/mainpage-info/achievements') {
          return http.Response('{}', 200);
        }
        requestCount++;
        if (requestCount == 1) return http.Response('{}', 400);
        return http.Response(
          jsonEncode({
            'grade10': {
              'students': [
                {'studentName': 'Reloaded Student', 'marks': '97%'},
              ],
            },
            'grade12': {'students': []},
            'sportsAchievements': [],
          }),
          200,
        );
      }),
    );

    await tester.pumpWidget(
      _withSchoolConfig(const AchievementsScreen(), config: service),
    );
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Unable to load achievements. Check your connection and try again.',
      ),
      findsOneWidget,
    );

    await tester.tap(find.widgetWithText(TextButton, 'Retry'));
    await tester.pumpAndSettle();

    expect(requestPath, '/api/mainpage-info/achievements');
    expect(authorizationHeader, isEmpty);
    expect(requestCount, 2);
    expect(find.text('Reloaded Student'), findsOneWidget);
    expect(
      find.text(
        'Unable to load achievements. Check your connection and try again.',
      ),
      findsNothing,
    );
  });

  testWidgets('StaffProfileCard contains the full photo without a blue strip', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: StaffProfileCard(
            image:
                'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
            name: 'Member',
            designation: '',
            heading: '',
            description: '',
            imageOnLeft: true,
          ),
        ),
      ),
    );
    await tester.pump();

    final image = tester.widget<Image>(find.byType(Image).first);
    expect(image.fit, BoxFit.contain);
    expect(
      find.byWidgetPredicate(
        (widget) =>
            widget is Container && widget.color == const Color(0xFF2F66D5),
      ),
      findsNothing,
    );
  });

  testWidgets(
    'SchoolScreen displays member records returned by the API in order',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        _withSchoolConfig(
          const SchoolScreen(),
          config: _MainPageInfoResponseService({
            'schoolContent': {
              'members': [
                {
                  'name': 'Second Member',
                  'designation': 'Teacher',
                  'photo': '',
                  'order': 2,
                },
                {
                  'name': 'First Member',
                  'designation': 'Principal',
                  'photo': '',
                  'order': 1,
                },
              ],
            },
          }),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('First Member'), findsOneWidget);
      expect(find.text('Second Member'), findsOneWidget);
      expect(
        tester.getTopLeft(find.text('First Member')).dy,
        lessThan(tester.getTopLeft(find.text('Second Member')).dy),
      );
    },
  );

  testWidgets('GradeContentManagementScreen uses a two-column grid on mobile', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      _withSchoolConfig(
        const GradeContentManagementScreen(),
        config: _TestSchoolConfigService(),
      ),
    );
    await tester.pumpAndSettle();

    final grids = tester.widgetList<GridView>(find.byType(GridView));
    expect(grids, hasLength(2));
    expect(
      grids.every(
        (grid) =>
            (grid.gridDelegate as SliverGridDelegateWithFixedCrossAxisCount)
                .crossAxisCount ==
            2,
      ),
      isTrue,
    );
    expect(find.text('Add Student'), findsNWidgets(2));
    expect(tester.takeException(), isNull);
  });

  testWidgets('GradeContentManagementScreen displays refreshed admin data', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      _withSchoolConfig(
        const GradeContentManagementScreen(),
        config: _TestSchoolConfigService(includeGradeContent: true),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Visible Admin Student'), findsOneWidget);
    expect(find.text('98%'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'GradeContentManagementScreen shows a retry state on load failure',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        _withSchoolConfig(
          const GradeContentManagementScreen(),
          config: _FailingTestSchoolConfigService(),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.textContaining('Could not load grade content'),
        findsOneWidget,
      );
      expect(find.text('Retry'), findsOneWidget);
      expect(find.text('Add Student'), findsNothing);
      expect(find.text('Previously Cached Student'), findsNothing);
    },
  );

  testWidgets('LoginScreen matches the reference sign-in layout', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(_withSchoolConfig(const LoginScreen()));
    await tester.pumpAndSettle();

    expect(find.text('School name'), findsNothing);
    expect(find.text('Username or email'), findsOneWidget);
    expect(find.text('Password'), findsOneWidget);
    expect(find.text('Forgot your password?'), findsOneWidget);
    expect(find.text('Sign In'), findsOneWidget);
    expect(find.text('Don\'t have an account? Register'), findsOneWidget);
    expect(
      find.text('Contact our school to get information about registration'),
      findsOneWidget,
    );
  });

  testWidgets('LanguageSelectionScreen stays within a narrow browser width', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider(create: (_) => AppState()),
          ChangeNotifierProvider(create: (_) => SchoolConfigService()),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const LanguageSelectionScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.text('Select your preferred Language'), findsOneWidget);
  });

  testWidgets('LanguageSelectionScreen confirms language selection', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider(create: (_) => AppState()),
          ChangeNotifierProvider(create: (_) => SchoolConfigService()),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const LanguageSelectionScreen(),
          routes: {
            AppRoutes.main: (_) =>
                const Scaffold(body: Center(child: Text('Main Screen'))),
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();

    expect(find.text('Are you sure?'), findsOneWidget);
    expect(find.text('Change language to English?'), findsOneWidget);
    await tester.tap(find.text('No'));
    await tester.pumpAndSettle();

    expect(find.text('Main Screen'), findsNothing);
    expect(
      Provider.of<AppState>(
        tester.element(find.byType(LanguageSelectionScreen)),
        listen: false,
      ).selectedLanguage,
      isNull,
    );
    expect(find.text('Continue'), findsNothing);

    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Yes'));
    await tester.pumpAndSettle();

    expect(
      Provider.of<AppState>(
        tester.element(find.text('Main Screen')),
        listen: false,
      ).selectedLanguage,
      LanguageOption.english,
    );
    expect(find.text('Main Screen'), findsOneWidget);
  });

  testWidgets(
    'AdminCreateIdScreen keeps Add User within narrow browser width',
    (WidgetTester tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const AdminCreateIdScreen(),
        ),
      );
      await tester.pump();

      expect(tester.takeException(), isNull);
      final addUserButton = find.widgetWithText(ElevatedButton, 'Add User');
      expect(addUserButton, findsOneWidget);
      final buttonRect = tester.getRect(addUserButton);
      expect(buttonRect.left, greaterThanOrEqualTo(0));
      expect(buttonRect.right, lessThanOrEqualTo(320));
      expect(find.text('Force reset of Password'), findsNothing);
    },
  );

  testWidgets('student account password requirement uses the admin action', (
    WidgetTester tester,
  ) async {
    final userService = _PasswordRequirementTestUserService(role: 'student');
    await tester.pumpWidget(
      MaterialApp(
        home: UpdateUserScreen(userId: 'fixture-id', userService: userService),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Force reset of Password'), findsOneWidget);
    expect(
      tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
      isFalse,
    );

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(find.text('Confirm password requirement'), findsOneWidget);
    await tester.tap(find.text('Confirm'));
    await tester.pumpAndSettle();

    expect(userService.updatedUserId, 'fixture-id');
    expect(userService.mustChangePassword, isTrue);
    expect(
      tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
      isTrue,
    );
  });

  testWidgets('admin accounts do not expose unsupported reset requirement', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: UpdateUserScreen(
          userId: 'fixture-id',
          userService: _PasswordRequirementTestUserService(role: 'admin'),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Force reset of Password'), findsNothing);
  });

  testWidgets(
    'ForgotPasswordScreen directs users to supported password assistance',
    (WidgetTester tester) async {
      await tester.pumpWidget(const MaterialApp(home: ForgotPasswordScreen()));
      await tester.pumpAndSettle();

      expect(find.text('Password assistance'), findsOneWidget);
      expect(find.text('Contact school administrator'), findsOneWidget);
      expect(
        find.textContaining('Google’s account recovery process'),
        findsOneWidget,
      );
      expect(
        find.textContaining('Do not send your current password'),
        findsOneWidget,
      );
      expect(find.text('Send OTP'), findsNothing);
      expect(find.text('Verify OTP'), findsNothing);
    },
  );

  testWidgets('CreateAccountScreen matches the reference registration layout', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(const MaterialApp(home: CreateAccountScreen()));
    await tester.pumpAndSettle();

    expect(find.text('Create an Account'), findsOneWidget);
    expect(find.text('Username'), findsOneWidget);
    expect(find.text('Email'), findsOneWidget);
    expect(find.text('Password'), findsOneWidget);
    expect(find.text('Password (Again)'), findsOneWidget);
    expect(find.text('Click here to Register Now!'), findsOneWidget);
    expect(
      find.text(
        'By clicking Register, you agree to our Privacy Policy and Terms of Use',
      ),
      findsOneWidget,
    );
  });

  testWidgets('SchoolScreen renders a staff profile list without blanking', (
    WidgetTester tester,
  ) async {
    SharedPreferences.setMockInitialValues({'founder_name': 'Test Founder'});
    await tester.pumpWidget(_withSchoolConfig(const SchoolScreen()));
    await tester.pumpAndSettle();

    expect(find.byType(StaffProfileCard), findsWidgets);
  });

  testWidgets(
    'SchoolContentManagementScreen arranges leadership cards in a responsive grid',
    (WidgetTester tester) async {
      tester.view.physicalSize = const Size(800, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        _withSchoolConfig(
          const SchoolContentManagementScreen(),
          config: _MainPageInfoResponseService({
            'schoolContent': {
              'founder': {'name': 'Founder', 'order': 1},
              'secretary': {'name': 'Secretary', 'order': 2},
              'headmaster': {'name': 'Headmaster', 'order': 3},
            },
          }),
        ),
      );
      await tester.pumpAndSettle();

      final photos = find.byKey(
        const ValueKey('school-leadership-photo-preview'),
      );
      final founder = tester.getTopLeft(photos.at(0));
      final secretary = tester.getTopLeft(photos.at(1));
      final headmaster = tester.getTopLeft(photos.at(2));
      expect(founder.dy, secretary.dy);
      expect(headmaster.dy, founder.dy);
      expect(tester.takeException(), isNull);

      tester.view.physicalSize = const Size(375, 1000);
      await tester.pumpAndSettle();

      final mobileFounder = tester.getTopLeft(photos.at(0));
      final mobileSecretary = tester.getTopLeft(photos.at(1));
      final mobileHeadmaster = tester.getTopLeft(photos.at(2));
      expect(mobileFounder.dy, mobileSecretary.dy);
      expect(mobileHeadmaster.dy, greaterThan(mobileFounder.dy));
      expect(tester.takeException(), isNull);

      tester.view.physicalSize = const Size(1200, 1000);
      await tester.pumpAndSettle();
      final desktopFounder = tester.getTopLeft(photos.at(0));
      final desktopSecretary = tester.getTopLeft(photos.at(1));
      final desktopHeadmaster = tester.getTopLeft(photos.at(2));
      expect(desktopFounder.dy, desktopSecretary.dy);
      expect(desktopHeadmaster.dy, desktopFounder.dy);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('SchoolContentManagementScreen stays usable on a narrow phone', (
    WidgetTester tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'founder_photo_base64': 'existing-photo',
      'founder_name': 'Test Founder',
      'secretary_name': 'Test Secretary',
      'headmaster_name': 'Test Headmaster',
    });
    tester.view.physicalSize = const Size(335, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      _withSchoolConfig(
        const SchoolContentManagementScreen(),
        config: _TestSchoolConfigService(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Test Founder'), findsOneWidget);
    expect(find.text('Test Secretary'), findsOneWidget);
    expect(find.text('Test Headmaster'), findsOneWidget);
    final photoPreview = find.byKey(
      const ValueKey('school-leadership-photo-preview'),
    );
    expect(photoPreview, findsNWidgets(3));
    expect(tester.getSize(photoPreview.first), const Size(110, 125));
    final founderCard = find.ancestor(
      of: photoPreview.first,
      matching: find.byType(Card),
    );
    expect(tester.getSize(founderCard.first).width, inInclusiveRange(140, 155));
    final founderPhotoTopLeft = tester.getTopLeft(photoPreview.at(0));
    final secretaryPhotoTopLeft = tester.getTopLeft(photoPreview.at(1));
    final headmasterPhotoTopLeft = tester.getTopLeft(photoPreview.at(2));
    expect(founderPhotoTopLeft.dy, secretaryPhotoTopLeft.dy);
    expect(secretaryPhotoTopLeft.dx, greaterThan(founderPhotoTopLeft.dx));
    expect(headmasterPhotoTopLeft.dy, greaterThan(founderPhotoTopLeft.dy));
    expect(find.text('Name not provided'), findsNothing);
    final editFounder = find.byTooltip('Edit Member Details').first;
    await tester.ensureVisible(editFounder);
    await tester.tap(editFounder);
    await tester.pumpAndSettle();

    expect(
      find.widgetWithText(OutlinedButton, 'Replace Image'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'School leadership cards show complete details and support edit and confirmed delete',
    (WidgetTester tester) async {
      SharedPreferences.setMockInitialValues({
        'founder_name': 'Test Founder',
        'founder_designation': 'Board Chair',
        'founder_vision_title': 'A Learning Vision',
        'founder_vision_description': 'A complete founder description.',
      });

      await tester.pumpWidget(
        _withSchoolConfig(
          const SchoolContentManagementScreen(),
          config: _TestSchoolConfigService(),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Test Founder'), findsOneWidget);
      final viewFounder = find.byTooltip('View Member Details').first;
      await tester.ensureVisible(viewFounder);
      await tester.tap(viewFounder);
      await tester.pumpAndSettle();

      expect(
        find.descendant(
          of: find.byType(Dialog),
          matching: find.text('A complete founder description.'),
        ),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('Close details'));
      await tester.pumpAndSettle();

      final editFounder = find.byTooltip('Edit Member Details').first;
      await tester.ensureVisible(editFounder);
      await tester.tap(editFounder);
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField).first).controller!.text,
        'Test Founder',
      );
      final cancelEdit = find.text('Cancel');
      await tester.ensureVisible(cancelEdit);
      await tester.tap(cancelEdit);
      await tester.pumpAndSettle();

      final deleteFounder = find.byTooltip('Delete Member Details').first;
      await tester.ensureVisible(deleteFounder);
      await tester.tap(deleteFounder);
      await tester.pumpAndSettle();
      expect(find.text('Delete Member Details?'), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
      await tester.pumpAndSettle();

      expect(find.text('Test Founder'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'Management member cards preserve view, edit, and confirmed delete actions',
    (WidgetTester tester) async {
      SharedPreferences.setMockInitialValues({
        'management_members':
            '[{"id":"member-1","photoBase64":"","name":"Test Member",'
            '"designation":"Trustee","title":"Community","description":'
            '"A complete member profile."}]',
      });

      await tester.pumpWidget(
        _withSchoolConfig(
          const SchoolContentManagementScreen(),
          config: _TestSchoolConfigService(),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Test Member'), findsOneWidget);
      final viewMember = find.byTooltip('View Test Member');
      await tester.ensureVisible(viewMember);
      await tester.tap(viewMember);
      await tester.pumpAndSettle();
      expect(
        find.descendant(
          of: find.byType(Dialog),
          matching: find.text('A complete member profile.'),
        ),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('Close details'));
      await tester.pumpAndSettle();

      final editMember = find.byTooltip('Edit Test Member');
      await tester.ensureVisible(editMember);
      await tester.tap(editMember);
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField).first).controller!.text,
        'Test Member',
      );
      final cancelEdit = find.text('Cancel');
      await tester.ensureVisible(cancelEdit);
      await tester.tap(cancelEdit);
      await tester.pumpAndSettle();

      final deleteMember = find.byTooltip('Delete Test Member');
      await tester.ensureVisible(deleteMember);
      await tester.tap(deleteMember);
      await tester.pumpAndSettle();
      expect(find.text('Delete Test Member?'), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
      await tester.pumpAndSettle();

      expect(find.text('Test Member'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('admin page titles fit a narrow phone without overflowing', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      _withSchoolConfig(
        const SchoolContentManagementScreen(),
        config: _TestSchoolConfigService(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('School Content Management'), findsOneWidget);
    expect(find.byType(FittedBox), findsWidgets);
    expect(tester.takeException(), isNull);

    await tester.pumpWidget(
      _withSchoolConfig(
        const GradeContentManagementScreen(),
        config: _TestSchoolConfigService(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Grade Content Management'), findsOneWidget);
    expect(find.byType(FittedBox), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('staff profile labels align vertically on a narrow phone', (
    WidgetTester tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: Padding(
            padding: EdgeInsets.all(8),
            child: StaffProfileCard(
              image: '',
              name: 'Sample School Principal',
              designation: 'Headmaster',
              heading: 'School Leadership',
              description: 'Supports students and the school community.',
              imageOnLeft: true,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final name = tester.getTopLeft(find.text('Sample School Principal'));
    final designation = tester.getTopLeft(find.text('Headmaster'));
    final heading = tester.getTopLeft(find.text('School Leadership'));
    expect(designation.dy, greaterThan(name.dy));
    expect(heading.dy, greaterThan(designation.dy));
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'SchoolContentManagementScreen back button returns to admin edit',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider(create: (_) => SchoolConfigService()),
          ],
          child: MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: const SchoolContentManagementScreen(),
            routes: {
              AppRoutes.adminMainEdit: (_) =>
                  const Scaffold(body: Text('Admin edit menu')),
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byTooltip('Back'));
      await tester.pumpAndSettle();

      expect(find.text('Admin edit menu'), findsOneWidget);
    },
  );

  testWidgets(
    'AppBottomNavigation switches to Logout when the user is logged in',
    (WidgetTester tester) async {
      final appState = AppState();

      await tester.pumpWidget(
        ChangeNotifierProvider<AppState>.value(
          value: appState,
          child: const MaterialApp(
            home: Scaffold(
              bottomNavigationBar: AppBottomNavigation(),
              body: SizedBox(),
            ),
          ),
        ),
      );

      expect(find.text('Login'), findsOneWidget);

      await appState.setLoggedIn(true);
      await tester.pump();

      expect(find.text('Logout'), findsOneWidget);
    },
  );

  testWidgets('HomeScreen hides Sign In for authenticated users', (
    tester,
  ) async {
    final appState = AppState();
    await appState.initialization;
    await appState.setAuthenticatedUser(
      userId: 'user-1',
      email: 'user@example.test',
      role: 'student',
      token: 'test-token',
    );
    addTearDown(appState.dispose);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AppState>.value(value: appState),
          ChangeNotifierProvider(create: (_) => SchoolConfigService()),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const HomeScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Sign In'), findsNothing);
  });

  testWidgets('Home poster touches the app bar and announcement spans width', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final appState = AppState();
    await appState.initialization;
    addTearDown(appState.dispose);
    final config = _HomeContentTestSchoolConfigService(const []);
    addTearDown(config.dispose);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AppState>.value(value: appState),
          ChangeNotifierProvider<SchoolConfigService>.value(value: config),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(
            appBar: CustomAppBar(title: 'MMHSS'),
            body: HomeScreen(),
          ),
        ),
      ),
    );
    await tester.pump();

    final appBarRect = tester.getRect(find.byType(AppBar));
    final poster = find.byWidgetPredicate(
      (widget) =>
          widget is SizedBox &&
          widget.width == double.infinity &&
          widget.height == 220,
    );
    expect(tester.getRect(poster).top, appBarRect.bottom);

    final marqueeFinder = find.byType(ImportantNewsMarquee);
    final marquee = tester.widget<ImportantNewsMarquee>(marqueeFinder);
    expect(marquee.horizontalPadding, 0);
    expect(marquee.seamlessLoop, isTrue);
    expect(tester.getRect(marqueeFinder).left, 0);
    expect(tester.getRect(marqueeFinder).right, 360);
  });

  testWidgets('Home announcement wraps at one complete text cycle', (
    tester,
  ) async {
    const title = 'School announcement';
    const speed = 80.0;
    const width = 240.0;
    tester.view.physicalSize = const Size(width, 120);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final textPainter = TextPainter(
      text: TextSpan(text: title, style: AppTextStyles.subtitle),
      maxLines: 1,
      textDirection: TextDirection.ltr,
    )..layout();
    final loopExtent = textPainter.width + 14;
    textPainter.dispose();

    await tester.pumpWidget(
      const MaterialApp(
        home: SizedBox(
          width: width,
          child: ImportantNewsMarquee(
            items: [NewsItem(title: title, description: '')],
            height: 30,
            pixelsPerSecond: speed,
            horizontalPadding: 0,
            seamlessLoop: true,
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(
      Duration(milliseconds: (loopExtent * 2.4 / speed * 1000).round()),
    );

    final scrollable = tester.state<ScrollableState>(
      find.descendant(
        of: find.byType(ListView),
        matching: find.byType(Scrollable),
      ),
    );
    expect(scrollable.position.pixels, lessThan(loopExtent));
  });

  testWidgets('Home content wraps long headings and descriptions on mobile', (
    tester,
  ) async {
    const width = 320.0;
    final longHeading = List.filled(160, 'd').join();
    final longDescription = List.filled(400, 's').join();
    const announcementHeading = 'Independence Day Announcement';
    final announcementDescription =
        'Independence Day ${List.filled(300, 's').join()}';
    tester.view.physicalSize = const Size(width, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final appState = AppState();
    await appState.initialization;
    addTearDown(appState.dispose);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AppState>.value(value: appState),
          ChangeNotifierProvider<SchoolConfigService>.value(
            value: _HomeContentTestSchoolConfigService([
              ManagementMember(
                name: '',
                designation: '',
                photoBase64: '',
                title: longHeading,
                description: longDescription,
              ),
              ManagementMember(
                name: '',
                designation: '',
                photoBase64: '',
                title: announcementHeading,
                description: announcementDescription,
              ),
            ]),
          ),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const HomeScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final heading = find.text(longHeading);
    final description = find.text(longDescription);
    expect(tester.getSize(heading).height, greaterThan(30));
    expect(tester.getSize(description).height, greaterThan(60));

    final announcement = find.text(announcementDescription);
    await tester.scrollUntilVisible(
      announcement,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(tester.getSize(announcement).height, greaterThan(30));

    for (final finder in [heading, description, announcement]) {
      final rect = tester.getRect(finder);
      expect(rect.left, greaterThanOrEqualTo(16));
      expect(rect.right, lessThanOrEqualTo(width - 16));
    }
    expect(tester.takeException(), isNull);
  });

  testWidgets('AppState clears an incomplete persisted login session', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'user_logged_in': true,
      'auth_user_id': 'user-1',
      'auth_user_email': 'user@example.test',
      'auth_user_role': 'admin',
      'auth_user_token': '',
    });

    final appState = AppState();
    await appState.initialization;
    addTearDown(appState.dispose);
    final preferences = await SharedPreferences.getInstance();

    await tester.pumpWidget(
      ChangeNotifierProvider<AppState>.value(
        value: appState,
        child: const MaterialApp(
          home: Scaffold(
            bottomNavigationBar: AppBottomNavigation(),
            body: SizedBox(),
          ),
        ),
      ),
    );

    expect(appState.isLoggedIn, isFalse);
    expect(appState.currentUserId, isNull);
    expect(appState.currentUserRole, isNull);
    expect(preferences.getBool('user_logged_in'), isFalse);
    expect(preferences.getString('auth_user_token'), '');
    expect(find.text('Login'), findsOneWidget);
    expect(find.text('Logout'), findsNothing);
  });

  testWidgets(
    'StudentInfoScreen shows an unavailable state without an authenticated student',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        ChangeNotifierProvider(
          create: (_) => AppState(),
          child: const MaterialApp(home: StudentInfoScreen()),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.text('Student information is currently unavailable.'),
        findsOneWidget,
      );
      expect(find.text('Student ID'), findsNothing);
    },
  );

  testWidgets('StudentManagementPage exposes the Add Student button', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      _withAppLocalizations(
        StudentManagementPage(studentService: _TestStudentService()),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Student'), findsOneWidget);
    expect(find.text('Add Student'), findsOneWidget);
  });

  testWidgets(
    'StudentManagementPage uses class/section dropdowns with a generated read-only student ID',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        _withAppLocalizations(
          StudentManagementPage(studentService: _TestStudentService()),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Add Student'));
      await tester.pumpAndSettle();

      expect(find.byType(DropdownButtonFormField<String>), findsNWidgets(2));
      expect(find.text('Class'), findsOneWidget);
      expect(find.text('Section'), findsOneWidget);

      final idField = find.widgetWithText(TextFormField, 'Student ID');
      expect(idField, findsOneWidget);
      final tf = tester.widget<TextFormField>(idField);
      expect(tf.enabled, isFalse);
      expect(tf.controller!.text, isNotEmpty);
      expect(tf.controller!.text.startsWith('STU'), isTrue);
    },
  );

  testWidgets(
    'StudentManagementPage shows saved students with edit and delete actions',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        _withAppLocalizations(
          StudentManagementPage(studentService: _TestStudentService()),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Add Student'));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.widgetWithText(TextFormField, 'Name'),
        'Naveen',
      );
      await tester.tap(find.byType(DropdownButtonFormField<String>).first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('10th').last);
      await tester.pumpAndSettle();
      await tester.tap(find.byType(DropdownButtonFormField<String>).last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('A').last);
      await tester.pumpAndSettle();
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Parent Name'),
        'Ravi',
      );
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Admission Number'),
        'ADM-101',
      );
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Mobile Number'),
        '9876543210',
      );
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Role'),
        'student',
      );
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Address'),
        'Street 1',
      );
      await tester.ensureVisible(find.text('Save Student'));
      await tester.pumpAndSettle();
      await tester.drag(find.byType(ListView).first, const Offset(0, -300));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Save Student'));
      await tester.pumpAndSettle();

      expect(find.text('Naveen'), findsOneWidget);
      expect(find.text('10th'), findsOneWidget);
      expect(find.byIcon(Icons.edit_outlined), findsOneWidget);
      expect(find.byIcon(Icons.delete_outline), findsOneWidget);
    },
  );

  testWidgets('GroupInfoEditPage renders empty student and staff group tabs', (
    WidgetTester tester,
  ) async {
    final group = Group(
      id: 'SAMUNI-2022-NCC2022',
      name: 'NCC2022',
      type: 'Other',
      description: 'NCC2022',
      status: 'Active',
      year: '2022',
    );

    await tester.pumpWidget(
      _withAppLocalizations(GroupInfoEditPage(group: group)),
    );
    await tester.pumpAndSettle();

    expect(find.text('Group Info Edit'), findsOneWidget);
    expect(find.text('Students'), findsWidgets);
    expect(find.text('No students found in this group.'), findsOneWidget);
    await tester.tap(find.text('Staff/Teachers').first);
    await tester.pumpAndSettle();
    expect(find.text('Staff/Teachers'), findsWidgets);
    expect(find.text('No staff found in this group.'), findsOneWidget);
  });

  testWidgets(
    'StaffHandbookPage renders saved sections in the dashboard grid',
    (WidgetTester tester) async {
      final service = _TestStaffHandbookService();

      await tester.pumpWidget(
        _withAppLocalizations(StaffHandbookPage(service: service)),
      );
      await tester.pumpAndSettle();

      expect(find.text('Introduction'), findsOneWidget);
      expect(find.text('School Policies'), findsOneWidget);
      expect(
        find.text('Staff attendance and weekly reporting process.'),
        findsOneWidget,
      );
    },
  );

  testWidgets('ImportantNewsTicker does not overflow', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 220,
            child: ImportantNewsTicker(
              items: [
                'This is a very long important news string that should scroll without causing a RenderFlex overflow in the ticker layout.',
              ],
            ),
          ),
        ),
      ),
    );

    await tester.pump(const Duration(milliseconds: 50));
    expect(tester.takeException(), isNull);
  });
}

class _TestStaffHandbookService extends StaffHandbookService {
  _TestStaffHandbookService();

  @override
  Future<StaffHandbook> getHandbook() async {
    return StaffHandbook(
      id: 'handbook-1',
      schoolId: 'default-school',
      sections: [
        HandbookSection(
          heading: 'Introduction',
          subSections: [
            HandbookSubSection(
              subHeading: 'Welcome',
              content: 'Staff attendance and weekly reporting process.',
            ),
          ],
        ),
        HandbookSection(
          heading: 'School Policies',
          subSections: [
            HandbookSubSection(
              subHeading: 'Code of conduct',
              content: 'Follow the school policies and duty schedule.',
            ),
          ],
        ),
      ],
    );
  }
}
