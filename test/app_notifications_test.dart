import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:school_app/utils/app_notifications.dart';

void main() {
  testWidgets('AppNotifications shows saved, deleted, and error popups', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => Column(
              children: [
                ElevatedButton(
                  onPressed: () => AppNotifications.showSaved(context),
                  child: const Text('Save'),
                ),
                ElevatedButton(
                  onPressed: () => AppNotifications.showDeleted(context),
                  child: const Text('Delete'),
                ),
                ElevatedButton(
                  onPressed: () =>
                      AppNotifications.showError(context, 'Network error'),
                  child: const Text('Error'),
                ),
              ],
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Save'));
    await tester.pump();
    expect(find.text('Saved successfully!'), findsOneWidget);
    expect(find.byIcon(Icons.check_circle_outline), findsOneWidget);

    await tester.tap(find.text('Delete'));
    await tester.pump();
    expect(find.text('Deleted successfully!'), findsOneWidget);
    expect(find.byIcon(Icons.delete_outline), findsOneWidget);

    await tester.tap(find.text('Error'));
    await tester.pump();
    expect(find.text('Network error'), findsOneWidget);
    expect(find.byIcon(Icons.error_outline), findsOneWidget);
  });
}
