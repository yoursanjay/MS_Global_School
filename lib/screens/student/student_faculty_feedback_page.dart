import 'package:flutter/material.dart';

import '../../routes/app_routes.dart';
import '../../widgets/navigation/app_bottom_navigation.dart';

class StudentFacultyFeedbackPage extends StatelessWidget {
  const StudentFacultyFeedbackPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('M.S Global School'),
        leading: IconButton(
          onPressed: () => navigateBack(context),
          icon: const Icon(Icons.arrow_back),
        ),
      ),
      body: const Center(child: Text('No academic feedback available.')),
      bottomNavigationBar: const AppBottomNavigation(),
    );
  }
}
