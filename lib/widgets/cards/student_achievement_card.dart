import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../theme/app_colors.dart';
import '../../utils/safe_image_helper.dart';

/// Compact student achievement card used in the 3-per-row achievements grid.
class StudentAchievementCard extends StatelessWidget {
  const StudentAchievementCard({
    super.key,
    required this.image,
    required this.studentName,
    required this.marks,
    this.fit = BoxFit.cover,
  });

  final String? image;
  final String studentName;
  final String marks;
  final BoxFit fit;

  Widget _buildImage() {
    const fallback = Center(
      child: Icon(Icons.image_outlined, color: AppColors.hintText),
    );

    return SafeImageHelper.buildImage(
      source: image,
      fit: fit,
      width: double.infinity,
      height: double.infinity,
      placeholder: Container(color: AppColors.divider),
      fallback: fallback,
    );
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.max,
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Flexible(
          fit: FlexFit.loose,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(6),
            child: AspectRatio(
              aspectRatio: 4 / 5,
              child: Container(color: AppColors.white, child: _buildImage()),
            ),
          ),
        ),
        const SizedBox(height: 8),
        Text(
          studentName,
          style: GoogleFonts.poppins(
            fontSize: 12,
            fontWeight: FontWeight.w500,
            color: const Color(0xFF222222),
          ),
          textAlign: TextAlign.center,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
        ),
        const SizedBox(height: 4),
        Text(
          marks,
          style: GoogleFonts.poppins(
            fontSize: 11,
            fontWeight: FontWeight.w400,
            color: const Color(0xFF616161),
          ),
          textAlign: TextAlign.center,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
      ],
    );
  }
}
