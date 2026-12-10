import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../models/staff_member.dart';
import '../../services/dummy_data_service.dart';
import '../../services/school_config_service.dart';
import '../../theme/app_colors.dart';
import '../../widgets/cards/staff_profile_card.dart';

class _OrderedSchoolMember {
  const _OrderedSchoolMember({
    required this.order,
    required this.sequence,
    required this.member,
  });

  final int order;
  final int sequence;
  final StaffMember member;
}

/// School tab screen showing key staff profiles.
class SchoolScreen extends StatelessWidget {
  const SchoolScreen({super.key});

  List<StaffMember> _buildStaffFromConfig(SchoolConfigService config) {
    final members = <_OrderedSchoolMember>[];
    var sequence = 0;

    if (config.founderName.isNotEmpty ||
        config.founderDesignation.isNotEmpty ||
        config.founderVisionTitle.isNotEmpty ||
        config.founderVisionDescription.isNotEmpty ||
        (config.founderPhotoBase64?.isNotEmpty ?? false)) {
      members.add(
        _OrderedSchoolMember(
          order: config.founderOrder,
          sequence: sequence++,
          member: StaffMember(
            name: config.founderName,
            designation: config.founderDesignation,
            heading: config.founderVisionTitle,
            description: config.founderVisionDescription,
            image: config.founderPhotoBase64 ?? '',
            imageOnLeft: true,
          ),
        ),
      );
    }

    if (config.secretaryName.isNotEmpty ||
        config.secretaryDesignation.isNotEmpty ||
        config.secretaryWelcomeTitle.isNotEmpty ||
        config.secretaryWelcomeMessage.isNotEmpty ||
        (config.secretaryPhotoBase64?.isNotEmpty ?? false)) {
      members.add(
        _OrderedSchoolMember(
          order: config.secretaryOrder,
          sequence: sequence++,
          member: StaffMember(
            name: config.secretaryName,
            designation: config.secretaryDesignation,
            heading: config.secretaryWelcomeTitle,
            description: config.secretaryWelcomeMessage,
            image: config.secretaryPhotoBase64 ?? '',
            imageOnLeft: false,
          ),
        ),
      );
    }

    if (config.headmasterName.isNotEmpty ||
        config.headmasterDesignation.isNotEmpty ||
        config.headmasterMessageTitle.isNotEmpty ||
        config.headmasterMessage.isNotEmpty ||
        (config.headmasterPhotoBase64?.isNotEmpty ?? false)) {
      members.add(
        _OrderedSchoolMember(
          order: config.headmasterOrder,
          sequence: sequence++,
          member: StaffMember(
            name: config.headmasterName,
            designation: config.headmasterDesignation,
            heading: config.headmasterMessageTitle,
            description: config.headmasterMessage,
            image: config.headmasterPhotoBase64 ?? '',
            imageOnLeft: true,
          ),
        ),
      );
    }

    for (var i = 0; i < config.managementMembers.length; i++) {
      final member = config.managementMembers[i];
      members.add(
        _OrderedSchoolMember(
          order: member.order,
          sequence: sequence++,
          member: StaffMember(
            name: member.name,
            designation: member.designation,
            heading: member.title,
            description: member.description,
            image: member.photoBase64,
            imageOnLeft: i.isEven,
          ),
        ),
      );
    }

    members.sort((left, right) {
      final order = left.order.compareTo(right.order);
      return order != 0 ? order : left.sequence.compareTo(right.sequence);
    });
    return members.map((entry) => entry.member).toList();
  }

  @override
  Widget build(BuildContext context) {
    final config = context.watch<SchoolConfigService>();

    return SafeArea(
      child: FutureBuilder<List<StaffMember>>(
        future: DummyDataService.getLeadership(),
        builder: (context, snapshot) {
          final configuredStaff = _buildStaffFromConfig(config);
          final staff = configuredStaff.isNotEmpty
              ? configuredStaff
              : snapshot.data ?? const <StaffMember>[];

          if (staff.isEmpty) {
            return const Center(
              child: Text('School information is currently unavailable.'),
            );
          }

          return ListView.builder(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
            itemCount: 1 + staff.length * 2,
            itemBuilder: (context, index) {
              if (index == 0) {
                return const Padding(
                  padding: EdgeInsets.symmetric(vertical: 8),
                  child: Text(
                    'Member Details',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
                  ),
                );
              }

              final staffIndex = (index - 1) ~/ 2;
              if ((index - 1).isEven) {
                final member = staff[staffIndex];
                return Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: StaffProfileCard(
                    image: member.image,
                    name: member.name,
                    designation: member.designation,
                    heading: member.heading,
                    description: member.description,
                    imageOnLeft: staffIndex.isEven,
                  ),
                );
              }

              return const Divider(color: AppColors.divider, thickness: 1);
            },
          );
        },
      ),
    );
  }
}
