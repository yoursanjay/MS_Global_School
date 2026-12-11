import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:school_app/models/user.dart';
import 'package:school_app/screens/login/mandatory_password_change_screen.dart';
import 'package:school_app/services/app_state.dart';
import 'package:school_app/services/user_service.dart';
import 'package:school_app/widgets/mandatory_password_change_gate.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('User.fromJson reads mustChangePassword and defaults to false', () {
    final pending = User.fromJson({
      'userId': 'Student01',
      'role': 'student',
      'mustChangePassword': true,
    });
    expect(pending.mustChangePassword, isTrue);

    final legacy = User.fromJson({
      'userId': 'Student02',
      'role': 'student',
    });
    expect(legacy.mustChangePassword, isFalse);
  });

  test('AppState.setAuthenticatedUser preserves mustChangePassword for pending and normal users', () async {
    final appState = AppState();
    await appState.initialization;
    await appState.setAuthenticatedUser(
      userId: 'Student01',
      email: 'student01@demo.msglobal.local',
      role: 'student',
      token: 'token-1',
      mustChangePassword: true,
    );
    expect(appState.mustChangePassword, isTrue);

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getBool('must_change_password'), isTrue);

    await appState.setAuthenticatedUser(
      userId: 'Student02',
      email: 'student02@demo.msglobal.local',
      role: 'student',
      token: 'token-2',
      mustChangePassword: false,
    );
    expect(appState.mustChangePassword, isFalse);
    expect(prefs.getBool('must_change_password'), isFalse);
  });

  testWidgets('MandatoryPasswordChangeGate blocks dashboard when mustChangePassword is true and allows normal users', (tester) async {
    final appState = AppState();
    await appState.initialization;
    await appState.setAuthenticatedUser(
      userId: 'Student01',
      email: 'student01@demo.msglobal.local',
      role: 'student',
      token: 'token-1',
      mustChangePassword: true,
    );

    await tester.pumpWidget(
      ChangeNotifierProvider<AppState>.value(
        value: appState,
        child: MaterialApp(
          home: MandatoryPasswordChangeGate(
            onPasswordChanged: () {},
            child: const Scaffold(body: Text('Normal Dashboard')),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(MandatoryPasswordChangeScreen), findsOneWidget);
    expect(find.text('Normal Dashboard'), findsNothing);

    await appState.setAuthenticatedUser(
      userId: 'Student01',
      email: 'student01@demo.msglobal.local',
      role: 'student',
      token: 'token-1',
      mustChangePassword: false,
    );
    await tester.pumpAndSettle();

    expect(find.byType(MandatoryPasswordChangeScreen), findsNothing);
    expect(find.text('Normal Dashboard'), findsOneWidget);
  });

  testWidgets('MandatoryPasswordChangeGate keeps user blocked until mustChangePassword is cleared', (tester) async {
    final appState = AppState();
    await appState.initialization;
    await appState.setAuthenticatedUser(
      userId: 'Student01',
      email: 'student01@demo.msglobal.local',
      role: 'student',
      token: 'token-1',
      mustChangePassword: true,
    );

    final userService = UserService(baseUrl: 'https://example.test');
    var callbackCount = 0;

    await tester.pumpWidget(
      ChangeNotifierProvider<AppState>.value(
        value: appState,
        child: MaterialApp(
          home: MandatoryPasswordChangeGate(
            userService: userService,
            onPasswordChanged: () => callbackCount += 1,
            child: const Scaffold(body: Text('Normal Dashboard')),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(MandatoryPasswordChangeScreen), findsOneWidget);
    expect(appState.mustChangePassword, isTrue);
    expect(callbackCount, 0);

    await appState.setAuthenticatedUser(
      userId: 'Student01',
      email: 'student01@demo.msglobal.local',
      role: 'student',
      token: 'token-1',
      mustChangePassword: false,
    );
    await tester.pumpAndSettle();

    expect(appState.mustChangePassword, isFalse);
    expect(find.text('Normal Dashboard'), findsOneWidget);
  });
}
