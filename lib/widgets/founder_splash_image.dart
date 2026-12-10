import 'package:flutter/material.dart';

import '../utils/safe_image_helper.dart';

class FounderSplashImage extends StatelessWidget {
  const FounderSplashImage({super.key, required this.imageBase64});

  final String? imageBase64;

  static const double _srcW = 928.0;
  static const double _srcH = 1137.0;

  @override
  Widget build(BuildContext context) {
    final screenWidth = MediaQuery.of(context).size.width;
    final aspectRatio = _srcW / _srcH;
    final imageWidth = (screenWidth * 0.45).clamp(120.0, 320.0);

    final child = SafeImageHelper.buildImage(
      source: imageBase64,
      fit: BoxFit.contain,
      fallback: const SizedBox.shrink(),
    );

    return SizedBox(
      width: imageWidth,
      child: AspectRatio(aspectRatio: aspectRatio, child: child),
    );
  }
}
