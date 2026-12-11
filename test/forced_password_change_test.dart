import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:school_app/config/api_config.dart';
import 'package:school_app/models/user.dart';
import 'package:school_app/routes/app_routes.dart';
import 'package:school_app/screens/login/login_screen.dart';
import 'package:school_app/screens/login/mandatory_password_change_screen.dart';
import 'package:school_app/services/app_state.dart';
import 'package:school_app/services/main_page_info_repository.dart';
import 'package:school_app/services/school_config_service.dart';
import 'package:school_app/services/user_service.dart';
import 'package:school_app/widgets/mandatory_password_change_gate.dart';

class _FakeUserService extends UserService {
  _FakeUserService({this.mustChangePassword = false});

  bool mustChangePassword;
  bool failPasswordUpdate = false;
  String storedPassword = 'CurrentPass123!';
  int loginCalls = 0;
  int authorizationCalls = 0;
  int updateCalls = 0;

  User _user(String token) => User(
    userId: 'fixture-user',
    email: 'student@example.test',
    role: 'student',
    token: token,
    mustChangePassword: mustChangePassword,
  );

  @override
  Future<User> login({
    required String identifier,
    required String password,
  }) async {
    loginCalls++;
    if (password != storedPassword) {
      throw ApiException(
        401,
        'Invalid credentials.',
        'https://test.invalid/login',
      );
    }
    return _user('login-token-$loginCalls');
  }

  @override
  Future<Map<String, dynamic>> checkEmailAuthorization({
    required String email,
    String? firebaseIdToken,
    String? appToken,
  }) async {
    authorizationCalls++;
    return {
      'authorized': true,
      'email': 'student@example.test',
      'role': 'student',
      'token': 'backend-token-$authorizationCalls',
      'mustChangePassword': mustChangePassword,
    };
  }

  @override
  Future<User> updateUser(
    String id, {
    String? email,
    String? password,
    String? currentPassword,
    String? role,
  }) async {
    updateCalls++;
    if (id != 'fixture-user' || currentPassword != storedPassword) {
      throw ApiException(
        403,
        'Password update rejected.',
        'https://test.invalid/users',
      );
    }
    if (failPasswordUpdate) throw Exception('Simulated update failure.');
    storedPassword = password!;
    mustChangePassword = false;
    return _user('');
  }
}

Future<AppState> _createAppState(_FakeUserService userService) async {
  final appState = AppState(userService: userService);
  await appState.initialization;
  return appState;
}

SchoolConfigService _createSchoolConfig() => SchoolConfigService(
  repository: MainPageInfoRepository(
    baseUrl: ApiConfig.baseUrl,
    client: MockClient((_) async => http.Response('{}', 200)),
  ),
);

Widget _appHarness({
  required AppState appState,
  required _FakeUserService userService,
  required Widget home,
  GlobalKey<NavigatorState>? navigatorKey,
  VoidCallback? onPasswordChanged,
}) {
  final schoolConfig = _createSchoolConfig();
  return MultiProvider(
    providers: [
      ChangeNotifierProvider<AppState>.value(value: appState),
      ChangeNotifierProvider<SchoolConfigService>.value(value: schoolConfig),
    ],
    child: MaterialApp(
      navigatorKey: navigatorKey,
      home: home,
      routes: {
        AppRoutes.studentDashboard: (_) =>
            const Scaffold(body: Text('Student dashboard')),
        '/direct-dashboard': (_) =>
            const Scaffold(body: Text('Direct dashboard')),
      },
      builder: (context, navigator) => MandatoryPasswordChangeGate(
        userService: userService,
        onPasswordChanged: onPasswordChanged ?? () {},
        child: navigator ?? const SizedBox.shrink(),
      ),
    ),
  );
}

Widget _screenHarness({required AppState appState, required Widget screen}) {
  return ChangeNotifierProvider<AppState>.value(
    value: appState,
    child: MaterialApp(home: screen),
  );
}

Future<void> _enterPasswordChange(
  WidgetTester tester, {
  String current = 'CurrentPass123!',
  String next = 'NewPassword123!',
  String confirmation = 'NewPassword123!',
}) async {
  await tester.enterText(
    find.byKey(const ValueKey('required-current-password')),
    current,
  );
  await tester.enterText(
    find.byKey(const ValueKey('required-new-password')),
    next,
  );
  await tester.enterText(
    find.byKey(const ValueKey('required-confirm-password')),
    confirmation,
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('older user responses default mustChangePassword to false', () {
    final user = User.fromJson({
      'userId': 'fixture-user',
      'email': 'student@example.test',
      'role': 'student',
    });
    expect(user.mustChangePassword, isFalse);
  });

  testWidgets('pending password login opens the mandatory screen', (
    tester,
  ) async {
    final service = _FakeUserService(mustChangePassword: true);
    final appState = await _createAppState(service);
    addTearDown(appState.dispose);

    await tester.pumpWidget(
      _appHarness(
        appState: appState,
        userService: service,
        home: LoginScreen(userService: service),
      ),
    );
    final fields = find.byType(TextField);
    await tester.enterText(fields.at(0), 'student@example.test');
    await tester.enterText(fields.at(1), 'CurrentPass123!');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sign In'));
    await tester.pumpAndSettle();

    expect(appState.isLoggedIn, isTrue);
    expect(appState.mustChangePassword, isTrue);
    expect(find.text('Change password to continue'), findsOneWidget);
    expect(find.text('Student dashboard'), findsNothing);
    expect(service.updateCalls, 0);
  });

  test(
    'session restoration refreshes and persists the backend requirement',
    () async {
      SharedPreferences.setMockInitialValues({
        'user_logged_in': true,
        'auth_user_id': 'fixture-user',
        'auth_user_email': 'student@example.test',
        'auth_user_role': 'student',
        'auth_user_token': 'previous-token',
        'must_change_password': false,
      });
      final service = _FakeUserService(mustChangePassword: true);

      final appState = await _createAppState(service);
      addTearDown(appState.dispose);
      final preferences = await SharedPreferences.getInstance();

      expect(appState.isLoggedIn, isTrue);
      expect(appState.mustChangePassword, isTrue);
      expect(appState.currentAuthToken, 'backend-token-1');
      expect(preferences.getBool('must_change_password'), isTrue);
    },
  );

  testWidgets('mandatory gate blocks normal and direct dashboard navigation', (
    tester,
  ) async {
    final service = _FakeUserService(mustChangePassword: true);
    final appState = await _createAppState(service);
    addTearDown(appState.dispose);
    await appState.setAuthenticatedUser(
      userId: 'fixture-user',
      email: 'student@example.test',
      role: 'student',
      token: 'backend-token',
      mustChangePassword: true,
    );
    final navigatorKey = GlobalKey<NavigatorState>();

    await tester.pumpWidget(
      _appHarness(
        appState: appState,
        userService: service,
        home: const Scaffold(body: Text('Normal dashboard')),
        navigatorKey: navigatorKey,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Change password to continue'), findsOneWidget);
    expect(find.text('Normal dashboard'), findsNothing);
    navigatorKey.currentState!.pushNamed('/direct-dashboard');
    await tester.pumpAndSettle();
    expect(find.text('Change password to continue'), findsOneWidget);
    expect(find.text('Direct dashboard'), findsNothing);
  });

  testWidgets('ordinary users continue to the role dashboard', (tester) async {
    final service = _FakeUserService(mustChangePassword: false);
    final appState = await _createAppState(service);
    addTearDown(appState.dispose);

    await tester.pumpWidget(
      _appHarness(
        appState: appState,
        userService: service,
        home: LoginScreen(userService: service),
      ),
    );
    final fields = find.byType(TextField);
    await tester.enterText(fields.at(0), 'student@example.test');
    await tester.enterText(fields.at(1), 'CurrentPass123!');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sign In'));
    await tester.pumpAndSettle();

    expect(appState.mustChangePassword, isFalse);
    expect(find.text('Student dashboard'), findsOneWidget);
    expect(find.text('Change password to continue'), findsNothing);
  });

  testWidgets('successful mandatory password change refreshes the session', (
    tester,
  ) async {
    final service = _FakeUserService(mustChangePassword: true);
    final appState = await _createAppState(service);
    addTearDown(appState.dispose);
    await appState.setAuthenticatedUser(
      userId: 'fixture-user',
      email: 'student@example.test',
      role: 'student',
      token: 'pending-token',
      mustChangePassword: true,
    );
    var completed = false;

    await tester.pumpWidget(
      _screenHarness(
        appState: appState,
        screen: MandatoryPasswordChangeScreen(
          userService: service,
          onPasswordChanged: () => completed = true,
        ),
      ),
    );
    await _enterPasswordChange(tester);
    await tester.tap(find.byKey(const ValueKey('required-password-submit')));
    await tester.pumpAndSettle();

    expect(service.updateCalls, 1);
    expect(service.storedPassword, 'NewPassword123!');
    expect(appState.mustChangePassword, isFalse);
    expect(appState.currentAuthToken, 'backend-token-2');
    expect(completed, isTrue);
  });

  testWidgets('failed mandatory password change keeps the requirement active', (
    tester,
  ) async {
    final service = _FakeUserService(mustChangePassword: true)
      ..failPasswordUpdate = true;
    final appState = await _createAppState(service);
    addTearDown(appState.dispose);
    await appState.setAuthenticatedUser(
      userId: 'fixture-user',
      email: 'student@example.test',
      role: 'student',
      token: 'pending-token',
      mustChangePassword: true,
    );
    var completed = false;

    await tester.pumpWidget(
      _screenHarness(
        appState: appState,
        screen: MandatoryPasswordChangeScreen(
          userService: service,
          onPasswordChanged: () => completed = true,
        ),
      ),
    );
    await _enterPasswordChange(tester);
    await tester.tap(find.byKey(const ValueKey('required-password-submit')));
    await tester.pumpAndSettle();

    expect(appState.mustChangePassword, isTrue);
    expect(service.storedPassword, 'CurrentPass123!');
    expect(
      find.byKey(const ValueKey('required-password-error')),
      findsOneWidget,
    );
    expect(completed, isFalse);
  });
}
