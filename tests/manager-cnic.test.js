const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeManagerCnicImage } = require('../utils/manager-cnic');

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test('CNIC image decoder accepts PNG and JPEG data with matching MIME types', () => {
    const png = Buffer.concat([pngSignature, Buffer.from('image-data')]);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xd9]);

    assert.deepEqual(
        decodeManagerCnicImage(png.toString('base64'), 'image/png', 'CNIC front'),
        png,
    );
    assert.deepEqual(
        decodeManagerCnicImage(jpeg.toString('base64'), 'image/jpeg', 'CNIC back'),
        jpeg,
    );
});

test('CNIC image decoder preserves an omitted optional side', () => {
    assert.equal(decodeManagerCnicImage(null, null, 'CNIC front'), null);
});

test('CNIC image decoder rejects invalid encodings, mismatched MIME types, and oversized files', () => {
    assert.throws(
        () => decodeManagerCnicImage('not-base64!', 'image/png', 'CNIC front'),
        { statusCode: 400 },
    );
    assert.throws(
        () => decodeManagerCnicImage(
            Buffer.from('not an image').toString('base64'),
            'image/png',
            'CNIC front',
        ),
        { statusCode: 400 },
    );
    assert.throws(
        () => decodeManagerCnicImage(
            Buffer.concat([pngSignature, Buffer.alloc(2 * 1024 * 1024)]).toString('base64'),
            'image/png',
            'CNIC front',
        ),
        { statusCode: 400 },
    );
});
