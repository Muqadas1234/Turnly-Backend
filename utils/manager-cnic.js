const MAX_MANAGER_CNIC_BYTES = 2 * 1024 * 1024;
const validBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function decodeManagerCnicImage(base64, mimeType, label) {
    if (base64 === undefined || base64 === null || base64 === '') return null;
    if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_MANAGER_CNIC_BYTES * 4 / 3) + 4) {
        const error = new Error(`${label} must be an image no larger than 2 MB`);
        error.statusCode = 400;
        throw error;
    }

    if (!validBase64.test(base64)) {
        const error = new Error(`${label} is not valid base64 data`);
        error.statusCode = 400;
        throw error;
    }

    const buffer = Buffer.from(base64, 'base64');
    const isPng = mimeType === 'image/png' && buffer.subarray(0, 8).equals(pngSignature);
    const isJpeg = mimeType === 'image/jpeg' &&
        buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (buffer.length === 0 || buffer.length > MAX_MANAGER_CNIC_BYTES || (!isPng && !isJpeg)) {
        const error = new Error(`${label} must be a valid PNG or JPEG image no larger than 2 MB`);
        error.statusCode = 400;
        throw error;
    }
    return buffer;
}

module.exports = { decodeManagerCnicImage };
