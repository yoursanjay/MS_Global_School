/// Management member item used in the School Content Management System.
class ManagementMember {
  ManagementMember({
    this.id = '',
    required this.photoBase64,
    required this.name,
    required this.designation,
    required this.title,
    required this.description,
    this.order = 0,
  });

  final String id;
  final String photoBase64;
  final String name;
  final String designation;
  final String title;
  final String description;
  final int order;

  factory ManagementMember.fromJson(Map<String, dynamic> json) {
    return ManagementMember(
      id: json['id'] as String? ?? '',
      photoBase64:
          json['photoBase64'] as String? ?? json['photo'] as String? ?? '',
      name: json['name'] as String? ?? '',
      designation: json['designation'] as String? ?? '',
      title: json['title'] as String? ?? '',
      description: json['description'] as String? ?? '',
      order: json['order'] is int
          ? json['order'] as int
          : int.tryParse(json['order']?.toString() ?? '') ?? 0,
    );
  }

  ManagementMember copyWith({int? order}) {
    return ManagementMember(
      id: id,
      photoBase64: photoBase64,
      name: name,
      designation: designation,
      title: title,
      description: description,
      order: order ?? this.order,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'photoBase64': photoBase64,
      'photo': photoBase64,
      'name': name,
      'designation': designation,
      'title': title,
      'description': description,
      if (order > 0) 'order': order,
    };
  }
}
