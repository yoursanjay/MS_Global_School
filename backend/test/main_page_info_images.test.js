'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { ObjectId } = require('mongodb');
const {
  createMainPageInfoResponsePipeline,
  externalizeLargeSchoolPhotos,
  getMainPageInfoImageField,
  getMainPageInfoImageGridFsId,
  getMainPageInfoImageKey,
  imageVersionToken,
  parseMainPageInfoImage,
  preserveStoredProfilePhotos,
  rebaseLegacyBackendImageReferences,
} = require('../main_page_info_images');
const { detectImageContentType, parseBase64Image } = require('../image_optimizer');

const jpegBytes = Buffer.from([
  0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x01,
  0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09,
  0x0a, 0x0b, 0x0c, 0x0d,
]);
const jpegBase64 = jpegBytes.toString('base64');

test('large public profile photos become versioned URLs without changing response field types', () => {
  const document = {
    updatedAt: '2026-01-02T03:04:05.000Z',
    schoolContent: {
      founder: { name: 'Founder', photo: '' },
      secretary: { name: 'Secretary', photo: '' },
      headmaster: { name: 'Headmaster', photo: '' },
      members: [{ name: 'Member', photo: '' }],
    },
    _imageMetadata: {
      founder: true,
      secretary: false,
      headmaster: true,
      members: [true],
    },
  };

  const response = externalizeLargeSchoolPhotos(
    document,
    'https://school.example/api/mainpage-info/image',
  );
  assert.equal(typeof response.schoolContent.founder.photo, 'string');
  assert.match(response.schoolContent.founder.photo, /^https:\/\/school\.example\/api\/mainpage-info\/image\/founder\?v=[a-f0-9]{24}$/);
  assert.equal(response.schoolContent.secretary.photo, '');
  assert.match(response.schoolContent.headmaster.photo, /\/headmaster\?v=/);
  assert.match(response.schoolContent.members[0].photo, /\/member-0\?v=/);
  assert.equal(document.schoolContent.founder.photo, '');
  assert.equal('_imageMetadata' in response, false);
  assert.equal(imageVersionToken(document.updatedAt), new URL(response.schoolContent.founder.photo).searchParams.get('v'));
});

test('image lookup only permits public school profile fields and preserves narrow projections', () => {
  assert.deepEqual(getMainPageInfoImageField('founder').projection, {
    'schoolContent.founder.photo': 1,
    updatedAt: 1,
  });
  assert.deepEqual(getMainPageInfoImageField('member-2').projection, {
    'schoolContent.members': { $slice: [2, 1] },
    updatedAt: 1,
  });
  assert.equal(getMainPageInfoImageField('gradePage.grade10.students.0.photo'), null);
  assert.equal(getMainPageInfoImageField('member-10001'), null);
  assert.equal(parseMainPageInfoImage(null, 'founder'), null);

  const document = {
    schoolContent: { founder: { photo: jpegBase64 } },
  };
  assert.deepEqual(parseMainPageInfoImage(document, 'founder'), {
    buffer: jpegBytes,
    contentType: 'image/jpeg',
  });
});

test('stale self-referential profile image URLs are omitted from responses only', () => {
  const imageBaseUrl = 'https://school-backend-staging.onrender.com/api/mainpage-info/image';
  const founderPhoto = `${imageBaseUrl}/founder?v=old`;
  const memberPhoto = `${imageBaseUrl}/member-0?v=old`;
  const document = {
    schoolContent: {
      founder: { name: '', designation: '', photo: founderPhoto },
      members: [{ id: '', name: '', designation: '', photo: memberPhoto }],
    },
    _imageMetadata: { founder: false, secretary: false, headmaster: false, members: [false] },
  };

  const response = externalizeLargeSchoolPhotos(document, imageBaseUrl);

  assert.equal(response.schoolContent.founder.photo, '');
  assert.equal(response.schoolContent.members[0].photo, '');
  assert.equal(document.schoolContent.founder.photo, founderPhoto);
  assert.equal(document.schoolContent.members[0].photo, memberPhoto);
});

test('GridFS image references accept ObjectIds and app-owned image URLs only', () => {
  const imageBaseUrl = 'https://school-backend-staging.onrender.com/api/mainpage-info/image';
  const id = '507f1f77bcf86cd799439011';

  assert.equal(getMainPageInfoImageGridFsId(new ObjectId(id), imageBaseUrl), id);
  assert.equal(getMainPageInfoImageGridFsId(id, imageBaseUrl), id);
  assert.equal(getMainPageInfoImageGridFsId(`/api/images/${id}`, imageBaseUrl), id);
  assert.equal(
    getMainPageInfoImageGridFsId(`https://school-app-1uep.onrender.com/api/images/${id}`, imageBaseUrl),
    id,
  );
  assert.equal(
    getMainPageInfoImageGridFsId(`https://untrusted.example/api/images/${id}`, imageBaseUrl),
    null,
  );
  assert.equal(
    getMainPageInfoImageGridFsId(`${imageBaseUrl}/founder`, imageBaseUrl),
    null,
  );
});

test('legacy backend image URLs rebase to the request origin without changing stored data', () => {
  const imageBaseUrl = 'https://school-backend-staging.onrender.com/api/mainpage-info/image';
  const document = {
    schoolSettings: {
      schoolPoster: 'https://school-app-1uep.onrender.com/api/images/507f1f77bcf86cd799439011?v=1',
    },
    splashScreen: {
      image: 'https://school-app-1uep.onrender.com/api/images/507f1f77bcf86cd799439012',
    },
    schoolContent: {
      members: [{ photo: 'https://school-app-1uep.onrender.com/uploads/member.jpg' }],
    },
    externalImage: 'https://cdn.example.com/api/images/507f1f77bcf86cd799439013',
    oldSitePage: 'https://school-app-1uep.onrender.com/about',
  };

  const response = rebaseLegacyBackendImageReferences(document, imageBaseUrl);

  assert.equal(
    response.schoolSettings.schoolPoster,
    'https://school-backend-staging.onrender.com/api/images/507f1f77bcf86cd799439011?v=1',
  );
  assert.equal(
    response.splashScreen.image,
    'https://school-backend-staging.onrender.com/api/images/507f1f77bcf86cd799439012',
  );
  assert.equal(
    response.schoolContent.members[0].photo,
    'https://school-backend-staging.onrender.com/uploads/member.jpg',
  );
  assert.equal(response.externalImage, document.externalImage);
  assert.equal(response.oldSitePage, document.oldSitePage);
  assert.equal(
    document.schoolSettings.schoolPoster,
    'https://school-app-1uep.onrender.com/api/images/507f1f77bcf86cd799439011?v=1',
  );
});

test('Mongo response projection removes large raw base64 photos and returns presence metadata', () => {
  const pipeline = createMainPageInfoResponsePipeline();
  assert.deepEqual(pipeline[0], { $limit: 1 });
  assert.equal(pipeline[1].$set._imageMetadata.founder.$let.vars.value.$convert.input, '$schoolContent.founder.photo');
  assert.equal(pipeline[1].$set._imageMetadata.members.$cond[1].$map.input, '$schoolContent.members');
  assert.equal(pipeline[2].$set['schoolContent.headmaster.photo'].$let.in.$cond[1], '');
});

test('image data decoding validates image bytes and derives MIME types for legacy base64', () => {
  assert.deepEqual(parseBase64Image(jpegBase64), {
    buffer: jpegBytes,
    contentType: 'image/jpeg',
  });
  assert.deepEqual(parseBase64Image(`data:image/jpeg;base64,${jpegBase64}`), {
    buffer: jpegBytes,
    contentType: 'image/jpeg',
  });
  assert.equal(parseBase64Image('not-an-image'), null);
  assert.equal(detectImageContentType(Buffer.from('not an image'), 'application/octet-stream'), 'application/octet-stream');
});

test('image lookup decodes a percent-encoded legacy data URI', () => {
  const document = {
    schoolContent: {
      founder: {
        photo: encodeURIComponent(`data:image/jpeg;base64,${jpegBase64}`),
      },
    },
  };

  assert.deepEqual(parseMainPageInfoImage(document, 'founder'), {
    buffer: jpegBytes,
    contentType: 'image/jpeg',
  });
});

test('saving generated profile image URLs retains the stored image data', () => {
  const imageBaseUrl = 'https://school.example/api/mainpage-info/image';
  const nextSchoolContent = {
    founder: {
      name: 'Updated Founder',
      photo: `${imageBaseUrl}/founder?v=version`,
    },
    members: [
      {
        id: 'member-1',
        name: 'Updated Member',
        photo: `${imageBaseUrl}/member-0?v=version`,
      },
    ],
  };
  const existingSchoolContent = {
    founder: { photo: jpegBase64 },
    members: [
      { id: 'member-2', photo: 'data:image/png;base64,other-image' },
      { id: 'member-1', photo: `data:image/jpeg;base64,${jpegBase64}` },
    ],
  };

  const saved = preserveStoredProfilePhotos(
    nextSchoolContent,
    existingSchoolContent,
    imageBaseUrl,
  );

  assert.equal(saved.founder.name, 'Updated Founder');
  assert.equal(saved.founder.photo, jpegBase64);
  assert.equal(saved.members[0].name, 'Updated Member');
  assert.equal(saved.members[0].photo, `data:image/jpeg;base64,${jpegBase64}`);
  assert.equal(nextSchoolContent.founder.photo, `${imageBaseUrl}/founder?v=version`);
});

test('generated image URLs without stored bytes are not persisted as profile photos', () => {
  const imageBaseUrl = 'https://school.example/api/mainpage-info/image';
  const saved = preserveStoredProfilePhotos(
    {
      secretary: { photo: `${imageBaseUrl}/secretary?v=version` },
      members: [{ photo: `${imageBaseUrl}/member-0?v=version` }],
    },
    {
      secretary: { photo: `${imageBaseUrl}/secretary?v=old-version` },
      members: [{ photo: `${imageBaseUrl}/member-0?v=old-version` }],
    },
    imageBaseUrl,
  );

  assert.equal(saved.secretary.photo, '');
  assert.equal(saved.members[0].photo, '');
  assert.equal(
    getMainPageInfoImageKey(
      `${imageBaseUrl}/member-0?v=version`,
      imageBaseUrl,
    ),
    'member-0',
  );
  assert.equal(
    getMainPageInfoImageKey(
      'https://other.example/api/mainpage-info/image/founder',
      imageBaseUrl,
    ),
    null,
  );
});

test('member image preservation follows the stable member ID after reordering', () => {
  const imageBaseUrl = 'https://school.example/api/mainpage-info/image';
  const saved = preserveStoredProfilePhotos(
    {
      members: [
        {
          id: 'member-1',
          photo: `${imageBaseUrl}/member-0?v=version`,
        },
      ],
    },
    {
      members: [
        { id: 'member-2', photo: 'data:image/png;base64,other-image' },
        { id: 'member-1', photo: `data:image/jpeg;base64,${jpegBase64}` },
      ],
    },
    imageBaseUrl,
  );

  assert.equal(saved.members[0].photo, `data:image/jpeg;base64,${jpegBase64}`);

  const unmatched = preserveStoredProfilePhotos(
    {
      members: [
        {
          id: 'new-member',
          photo: `${imageBaseUrl}/member-0?v=version`,
        },
      ],
    },
    {
      members: [{ id: 'old-member', photo: 'data:image/png;base64,other-image' }],
    },
    imageBaseUrl,
  );

  assert.equal(unmatched.members[0].photo, '');
});
