import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../theme/app_colors.dart';
import '../../utils/safe_image_helper.dart';

/// Reusable staff profile card used on the School tab.
class StaffProfileCard extends StatelessWidget {
  const StaffProfileCard({
    super.key,
    required this.image,
    required this.name,
    required this.designation,
    required this.heading,
    required this.description,
    required this.imageOnLeft,
  });

  final String image;
  final String name;
  final String designation;
  final String heading;
  final String description;
  final bool imageOnLeft;

  Widget _emptyProfileImage() {
    return Container(
      color: AppColors.divider,
      child: const Icon(
        Icons.person_outline,
        size: 48,
        color: AppColors.hintText,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final compact = MediaQuery.sizeOf(context).width < 380;
    final paragraphs = description
        .split('\n\n')
        .map((paragraph) => paragraph.trim())
        .where((paragraph) => paragraph.isNotEmpty)
        .toList(growable: false);

    final imageWidget = Container(
      width: compact ? 88 : 100,
      height: compact ? 88 : 100,
      decoration: BoxDecoration(
        color: AppColors.white,
        border: Border.all(color: const Color(0xFFBDBDBD), width: 1),
        borderRadius: BorderRadius.zero,
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.zero,
        child: SafeImageHelper.buildImage(
          source: image,
          fit: BoxFit.contain,
          width: double.infinity,
          height: double.infinity,
          placeholder: Container(color: AppColors.divider),
          fallback: _emptyProfileImage(),
        ),
      ),
    );

    final firstParagraph = paragraphs.isNotEmpty ? paragraphs.first : '';
    final remainingParagraphs = paragraphs.length > 1
        ? paragraphs.sublist(1)
        : <String>[];

    final content = Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (name.trim().isNotEmpty)
            Text(
              name.trim(),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: GoogleFonts.poppins(
                fontSize: 14,
                fontWeight: FontWeight.w700,
                color: const Color(0xFF000000),
              ),
            ),
          if (designation.trim().isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(
              designation.trim(),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: GoogleFonts.poppins(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: const Color(0xFF000000),
              ),
            ),
          ],
          if (heading.trim().isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              heading.trim(),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: GoogleFonts.poppins(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: const Color(0xFF000000),
              ),
            ),
          ],
          if (firstParagraph.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              firstParagraph,
              style: GoogleFonts.poppins(
                fontSize: 11,
                height: 1.25,
                letterSpacing: 0,
                color: const Color(0xFF333333),
              ),
              textAlign: TextAlign.left,
            ),
          ],
        ],
      ),
    );

    final memberCard = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (imageOnLeft) ...[imageWidget, const SizedBox(width: 12)],
            content,
            if (!imageOnLeft) ...[const SizedBox(width: 12), imageWidget],
          ],
        ),
        if (remainingParagraphs.isNotEmpty) ...[
          const SizedBox(height: 12),
          for (var i = 0; i < remainingParagraphs.length; i++) ...[
            Text(
              remainingParagraphs[i],
              style: GoogleFonts.poppins(
                fontSize: 11,
                height: 1.25,
                letterSpacing: 0,
                color: const Color(0xFF333333),
              ),
              textAlign: TextAlign.left,
            ),
            if (i != remainingParagraphs.length - 1) const SizedBox(height: 6),
          ],
        ],
      ],
    );

    return memberCard;
  }
}
