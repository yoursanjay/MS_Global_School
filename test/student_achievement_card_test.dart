import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:school_app/widgets/cards/student_achievement_card.dart';

const _jpegBase64 = '''
/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSo
pGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKC
goKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAA
AAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAA
AAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKpAB//Z
''';

Future<void> _pumpCard(
  WidgetTester tester,
  String? image, {
  BoxFit fit = BoxFit.cover,
}) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Center(
          child: SizedBox(
            width: 140,
            height: 220,
            child: StudentAchievementCard(
              image: image,
              studentName: 'Student',
              marks: '95%',
              fit: fit,
            ),
          ),
        ),
      ),
    ),
  );
}

void main() {
  testWidgets('renders raw Base64 JPEG through Image.memory', (tester) async {
    await _pumpCard(tester, _jpegBase64, fit: BoxFit.contain);
    await tester.pumpAndSettle();

    final image = tester.widget<Image>(find.byType(Image));
    expect(image.image, isA<MemoryImage>());
    expect(
      (image.image as MemoryImage).bytes.take(3),
      orderedEquals([0xff, 0xd8, 0xff]),
    );
    expect(image.fit, BoxFit.contain);
    expect(tester.takeException(), isNull);
  });

  testWidgets('strips a data image Base64 prefix before decoding', (
    tester,
  ) async {
    await _pumpCard(tester, 'data:image/jpeg;base64,$_jpegBase64');
    await tester.pumpAndSettle();

    final image = tester.widget<Image>(find.byType(Image));
    expect(image.image, isA<MemoryImage>());
    expect(
      (image.image as MemoryImage).bytes.take(3),
      orderedEquals([0xff, 0xd8, 0xff]),
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('does not fetch legacy Render-hosted images', (tester) async {
    await _pumpCard(tester, 'https://school-app-1uep.onrender.com/image.jpg');
    await tester.pump();

    expect(find.byType(CachedNetworkImage), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('keeps HTTP image URLs on CachedNetworkImage', (tester) async {
    const url = 'https://school.example/student.jpg';
    await _pumpCard(tester, url);
    await tester.pump();

    final image = tester.widget<CachedNetworkImage>(
      find.byType(CachedNetworkImage),
    );
    expect(image.imageUrl, url);
    expect(image.fit, BoxFit.cover);
  });

  testWidgets('shows the placeholder for null and empty images', (
    tester,
  ) async {
    for (final source in <String?>[null, '', '  ']) {
      await _pumpCard(tester, source);
      await tester.pump();
      expect(find.byIcon(Icons.image_outlined), findsOneWidget);
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('shows the placeholder for malformed Base64', (tester) async {
    await _pumpCard(tester, 'not-valid-base64?!');
    await tester.pump();

    expect(find.byIcon(Icons.image_outlined), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('shows the placeholder when decoded Base64 is not an image', (
    tester,
  ) async {
    await _pumpCard(tester, 'SGVsbG8=');
    await tester.pumpAndSettle();

    expect(find.byIcon(Icons.image_outlined), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
