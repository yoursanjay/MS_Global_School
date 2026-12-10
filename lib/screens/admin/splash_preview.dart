import 'package:flutter/material.dart';

import '../../theme/app_colors.dart';
import '../../widgets/splash_branding_content.dart';

class SplashPreview extends StatelessWidget {
  const SplashPreview({
    super.key,
    this.imageBase64,
    required this.title,
    required this.subtitle,
    required this.since,
    this.quote,
    this.imageScale = 1.0,
    this.imageOffsetX = 0.0,
    this.imageOffsetY = 0.0,
  });

  final String? imageBase64;
  final String title;
  final String subtitle;
  final String since;
  final String? quote;
  final double imageScale;
  final double imageOffsetX;
  final double imageOffsetY;

  @override
  Widget build(BuildContext context) {
    return Container(
      color: AppColors.primary,
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          SplashBrandingContent(
            image: imageBase64,
            title: title,
            subtitle: subtitle,
            since: since,
            quote: quote ?? '',
            imageScale: imageScale,
            imageOffsetX: imageOffsetX,
            imageOffsetY: imageOffsetY,
          ),
          const SizedBox(height: 12),
          ElevatedButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Close Preview'),
          ),
        ],
      ),
    );
  }
}
