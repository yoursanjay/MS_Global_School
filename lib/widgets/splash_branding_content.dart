import 'package:flutter/material.dart';

import '../theme/app_colors.dart';
import '../theme/app_text_styles.dart';
import '../utils/safe_image_helper.dart';

class SplashBrandingContent extends StatelessWidget {
  const SplashBrandingContent({
    super.key,
    required this.title,
    required this.subtitle,
    required this.since,
    required this.quote,
    required this.image,
    this.imageScale = 1,
    this.imageOffsetX = 0,
    this.imageOffsetY = 0,
  });

  final String title;
  final String subtitle;
  final String since;
  final String quote;
  final String? image;
  final double imageScale;
  final double imageOffsetX;
  final double imageOffsetY;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final availableWidth = constraints.maxWidth.isFinite
            ? constraints.maxWidth
            : MediaQuery.sizeOf(context).width;
        final imageSize = (availableWidth * 0.36)
            .clamp(120.0, 140.0)
            .toDouble();
        final safeImageScale = !imageScale.isFinite || imageScale.abs() < 0.01
            ? 1.0
            : imageScale.clamp(-1000.0, 1000.0).toDouble();
        final safeOffsetX = _safeOffset(imageOffsetX);
        final safeOffsetY = _safeOffset(imageOffsetY);
        final trimmedSince = since.trim();
        final trimmedSubtitle = subtitle.trim();
        final trimmedQuote = quote.trim();

        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            SizedBox(
              width: imageSize,
              height: imageSize,
              child: ClipOval(
                child: Transform.translate(
                  offset: Offset(safeOffsetX, safeOffsetY),
                  child: Transform.scale(
                    scale: safeImageScale,
                    child: SizedBox.expand(child: _buildImage()),
                  ),
                ),
              ),
            ),
            if (trimmedSince.isNotEmpty) ...[
              const SizedBox(height: 34),
              Text(
                'Since $trimmedSince',
                textAlign: TextAlign.center,
                style: AppTextStyles.subtitle.copyWith(
                  color: AppColors.white,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 12),
            ] else
              const SizedBox(height: 34),
            Text(
              title,
              textAlign: TextAlign.center,
              style: AppTextStyles.appTitle.copyWith(
                color: AppColors.white,
                fontSize: 21,
                fontWeight: FontWeight.w600,
              ),
            ),
            if (trimmedSubtitle.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                trimmedSubtitle,
                textAlign: TextAlign.center,
                style: AppTextStyles.body.copyWith(
                  color: AppColors.white.withValues(alpha: 0.9),
                ),
              ),
            ],
            if (trimmedQuote.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                '"$trimmedQuote"',
                textAlign: TextAlign.center,
                style: AppTextStyles.body.copyWith(
                  color: AppColors.white.withValues(alpha: 0.95),
                  fontStyle: FontStyle.italic,
                ),
              ),
            ],
          ],
        );
      },
    );
  }

  double _safeOffset(double value) {
    if (!value.isFinite) return 0;
    return value.clamp(-1000000.0, 1000000.0) * 40;
  }

  Widget _buildImage() {
    const fallback = Center(
      child: Icon(Icons.person, color: AppColors.primaryText),
    );
    return SafeImageHelper.buildImage(
      source: image,
      fit: BoxFit.cover,
      fallback: fallback,
      placeholder: fallback,
    );
  }
}
