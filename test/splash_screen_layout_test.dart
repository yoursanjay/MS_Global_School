import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:school_app/app.dart';
import 'package:school_app/routes/app_routes.dart';
import 'package:school_app/screens/language/language_selection_screen.dart';
import 'package:school_app/screens/splash/splash_screen.dart';
import 'package:school_app/services/app_state.dart';
import 'package:school_app/services/splash_config_service.dart';
import 'package:school_app/theme/app_colors.dart';
import 'package:school_app/widgets/splash_branding_content.dart';

void main() {
  testWidgets('splash transforms stay finite for invalid configured values', (
    tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SplashBrandingContent(
            title: 'School',
            subtitle: '',
            since: '',
            quote: '',
            image: null,
            imageScale: double.nan,
            imageOffsetX: double.infinity,
            imageOffsetY: double.negativeInfinity,
          ),
        ),
      ),
    );

    expect(tester.takeException(), isNull);
    final transforms = tester.widgetList<Transform>(find.byType(Transform));
    expect(transforms.length, greaterThanOrEqualTo(2));
    for (final transform in transforms) {
      expect(
        transform.transform.storage.every((value) => value.isFinite),
        isTrue,
      );
    }
  });

  testWidgets('SchoolApp renders splash then reaches language selection', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const SchoolApp());
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.byType(SplashScreen), findsOneWidget);

    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.byType(LanguageSelectionScreen), findsOneWidget);
  });

  testWidgets('splash content adapts without overflow across screen sizes', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'splash_title': 'School Title',
      'splash_subtitle': 'Learning together',
      'splash_since': '1987',
      'splash_quote': 'A school quote',
    });

    final appState = AppState();
    await appState.initialization;
    addTearDown(appState.dispose);
    final splashConfig = SplashConfigService();
    addTearDown(splashConfig.dispose);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    const sizes = [
      Size(375, 812),
      Size(768, 1024),
      Size(1440, 900),
      Size(812, 375),
    ];

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AppState>.value(value: appState),
          ChangeNotifierProvider<SplashConfigService>.value(
            value: splashConfig,
          ),
        ],
        child: MaterialApp(
          routes: {
            AppRoutes.language: (_) =>
                const Scaffold(body: Text('Language selection')),
          },
          home: const SplashScreen(targetRoute: AppRoutes.language),
        ),
      ),
    );

    expect(
      tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor,
      AppColors.primary,
    );

    for (final size in sizes) {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = size;
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(tester.takeException(), isNull, reason: 'Viewport $size');
      expect(find.text('School Title'), findsOneWidget);
      expect(find.text('Learning together'), findsOneWidget);
      expect(find.text('Since 1987'), findsOneWidget);
      expect(find.text('"A school quote"'), findsOneWidget);
    }

    splashConfig.since = '';
    splashConfig.notifyListeners();
    await tester.pump();
    expect(find.text('Since 1987'), findsNothing);
    expect(find.text('Since '), findsNothing);

    splashConfig.since = '2001';
    splashConfig.notifyListeners();
    await tester.pump();
    expect(find.text('Since 2001'), findsOneWidget);

    splashConfig.since = '';
    splashConfig.notifyListeners();
    await tester.pump();
    expect(find.text('Since 2001'), findsNothing);

    splashConfig.since = '   ';
    splashConfig.notifyListeners();
    await tester.pump();
    expect(find.textContaining('Since'), findsNothing);

    await tester.pump(const Duration(milliseconds: 600));
    await tester.pumpAndSettle();
    expect(find.text('Language selection'), findsOneWidget);
  });
}
