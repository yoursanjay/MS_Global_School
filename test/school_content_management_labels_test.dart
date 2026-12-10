import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:school_app/generated/l10n/app_localizations.dart';
import 'package:school_app/models/main_page_info.dart';
import 'package:school_app/models/management_member.dart';
import 'package:school_app/screens/admin/school_content_management.dart';
import 'package:school_app/screens/school/school_screen.dart';
import 'package:school_app/services/main_page_info_repository.dart';
import 'package:school_app/services/school_config_service.dart';
import 'package:school_app/widgets/cards/staff_profile_card.dart';

TextField _fieldWithLabel(WidgetTester tester, String label) {
  return tester
      .widgetList<TextField>(find.byType(TextField))
      .singleWhere((field) => field.decoration?.labelText == label);
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('leadership cards and edit dialogs use generic member labels', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'founder_name': 'Existing Founder',
      'secretary_name': 'Existing Secretary',
      'headmaster_name': 'Existing Headmaster',
    });

    await tester.pumpWidget(
      ChangeNotifierProvider(
        create: (_) => SchoolConfigService(),
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const SchoolContentManagementScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('School Leadership'), findsOneWidget);
    expect(find.text('Founder'), findsNothing);
    expect(find.text('Secretary'), findsNothing);
    expect(find.text('Headmaster'), findsNothing);
    expect(find.text('Management Members'), findsNothing);
    expect(find.byTooltip('Edit Member Details'), findsNWidgets(3));

    await tester.tap(find.byTooltip('Edit Member Details').first);
    await tester.pumpAndSettle();

    expect(find.text('Edit Member Details'), findsOneWidget);
    expect(find.text('Name'), findsOneWidget);
    expect(find.text('Designation'), findsOneWidget);
    expect(find.text('Vision Title'), findsOneWidget);
    expect(find.text('Vision Description'), findsOneWidget);
    expect(find.text('Display Order'), findsOneWidget);
    expect(
      _fieldWithLabel(tester, 'Name').controller!.text,
      'Existing Founder',
    );
  });

  testWidgets(
    'adding and editing a member inserts and swaps display positions',
    (tester) async {
      SharedPreferences.setMockInitialValues({
        'founder_name': 'First Existing Member',
        'secretary_name': 'Second Existing Member',
        'headmaster_name': 'Third Existing Member',
      });

      var storedPayload = MainPageInfo(
        homeContent: const [
          ManagementMemberModel(
            id: 'home-content',
            name: 'Existing Home Item',
            title: 'Home content',
          ),
        ],
        schoolContent: SchoolContentModel(
          founder: const FounderModel(name: 'First Existing Member'),
          secretary: const SecretaryModel(name: 'Second Existing Member'),
          headmaster: const HeadmasterModel(name: 'Third Existing Member'),
        ),
      ).toJson();
      var savedPath = '';
      final repository = MainPageInfoRepository(
        baseUrl: 'https://backend.example.test',
        client: MockClient((request) async {
          if (request.method == 'PUT') {
            savedPath = request.url.path;
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            if (savedPath == '/api/mainpage-info/content') {
              storedPayload = {...storedPayload, 'schoolContent': body};
            } else {
              storedPayload = body;
            }
          }
          return http.Response(jsonEncode(storedPayload), 200);
        }),
      );
      final service = SchoolConfigService(repository: repository);

      await tester.pumpWidget(
        ChangeNotifierProvider.value(
          value: service,
          child: MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: const SchoolContentManagementScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Add Member'));
      await tester.tap(find.text('Add Member'));
      await tester.pumpAndSettle();

      expect(_fieldWithLabel(tester, 'Display Order').controller!.text, '4');
      await tester.enterText(
        find.byWidget(_fieldWithLabel(tester, 'Name')),
        'Added Member',
      );
      await tester.enterText(
        find.byWidget(_fieldWithLabel(tester, 'Designation')),
        'Trustee',
      );
      await tester.enterText(
        find.byWidget(_fieldWithLabel(tester, 'Display Order')),
        '2',
      );
      await tester.enterText(
        find.byWidget(_fieldWithLabel(tester, 'Vision Title')),
        'Community Vision',
      );
      await tester.enterText(
        find.byWidget(_fieldWithLabel(tester, 'Vision Description')),
        'Supports the school community.',
      );
      await tester.ensureVisible(find.text('Save'));
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(find.text('Added Member'), findsOneWidget);

      await tester.tap(find.byTooltip('Edit Added Member'));
      await tester.pumpAndSettle();
      expect(_fieldWithLabel(tester, 'Display Order').controller!.text, '2');
      await tester.enterText(
        find.byWidget(_fieldWithLabel(tester, 'Display Order')),
        '1',
      );
      await tester.ensureVisible(find.text('Save'));
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();

      for (var index = 0; index < 3; index++) {
        final editFinder = find.byTooltip('Edit Member Details').at(index);
        await tester.ensureVisible(editFinder);
        await tester.tap(editFinder);
        await tester.pumpAndSettle();
        expect(
          _fieldWithLabel(tester, 'Display Order').controller!.text,
          '${index + 2}',
        );
        await tester.ensureVisible(find.text('Cancel'));
        await tester.tap(find.text('Cancel'));
        await tester.pumpAndSettle();
      }

      await tester.ensureVisible(find.text('Save Content'));
      await tester.tap(find.text('Save Content'));
      await tester.pumpAndSettle();
      expect(find.text('Saved successfully!'), findsOneWidget);
      expect(savedPath, '/api/mainpage-info/content');
      expect(storedPayload['homeContent'][0]['title'], 'Home content');

      final savedContent = Map<String, dynamic>.from(
        storedPayload['schoolContent'] as Map,
      );
      expect(savedContent['members'][0]['order'], 1);
      expect(savedContent['members'][0]['name'], 'Added Member');
      expect(savedContent['members'][0]['designation'], 'Trustee');
      expect(savedContent['members'][0]['title'], 'Community Vision');
      expect(
        savedContent['members'][0]['description'],
        'Supports the school community.',
      );
      expect(savedContent['members'][0]['id'], isNot('Added Member'));
      expect(savedContent['founder']['order'], 2);
      expect(savedContent['secretary']['order'], 3);
      expect(savedContent['headmaster']['order'], 4);

      final reloadedService = SchoolConfigService(repository: repository);
      await tester.pumpWidget(
        ChangeNotifierProvider.value(
          value: reloadedService,
          child: const MaterialApp(home: SchoolScreen()),
        ),
      );
      await tester.pumpAndSettle();
      final displayedNames = tester
          .widgetList<StaffProfileCard>(find.byType(StaffProfileCard))
          .map((card) => card.name)
          .toList();
      expect(displayedNames, [
        'Added Member',
        'First Existing Member',
        'Second Existing Member',
        'Third Existing Member',
      ]);
    },
  );

  test('school content model persists display order for every profile', () {
    final content = SchoolContentModel.fromJson({
      'founder': {'name': 'Member A', 'order': 3},
      'secretary': {'name': 'Member B', 'order': 1},
      'headmaster': {'name': 'Member C', 'order': 2},
      'members': [
        {'id': 'member-d', 'name': 'Member D', 'order': 4},
      ],
    });

    final serialized = content.toJson();
    expect(serialized['founder']['order'], 3);
    expect(serialized['secretary']['order'], 1);
    expect(serialized['headmaster']['order'], 2);
    expect(serialized['members'][0]['order'], 4);
  });

  testWidgets('School tab displays configured members by saved order', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(900, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    SharedPreferences.setMockInitialValues({
      'founder_name': 'Member A',
      'founder_display_order': '3',
      'secretary_name': 'Member B',
      'secretary_display_order': '1',
      'headmaster_name': 'Member C',
      'headmaster_display_order': '2',
      'management_members': jsonEncode([
        ManagementMember(
          id: 'member-d',
          photoBase64: 'cGhvdG8=',
          name: 'Member D',
          designation: 'Community Member',
          title: 'Community Vision',
          description: 'Existing management member',
          order: 4,
        ).toJson(),
      ]),
    });

    await tester.pumpWidget(
      ChangeNotifierProvider(
        create: (_) => SchoolConfigService(),
        child: const MaterialApp(home: SchoolScreen()),
      ),
    );
    await tester.pumpAndSettle();

    final displayedNames = tester
        .widgetList<StaffProfileCard>(find.byType(StaffProfileCard))
        .map((card) => card.name)
        .toList();
    expect(displayedNames, ['Member B', 'Member C', 'Member A', 'Member D']);
    expect(find.text('Member Details'), findsOneWidget);
    expect(find.text('Founder'), findsNothing);
    expect(find.text('Secretary'), findsNothing);
    expect(find.text('Headmaster'), findsNothing);
  });
}
