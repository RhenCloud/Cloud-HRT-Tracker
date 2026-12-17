/**
 * Photo compression for lab report attachments.
 *
 * The constraints are set by the sync pipe, not by aesthetics: payload JSON
 * travels encrypted but unpooled, and a phone camera photo is 3–8 MB of
 * noise a lab report never needs. The target is legibility — text on a
 * printed report — which survives aggressive downscaling because print
 * resolution dwarfs screen resolution.
 *
 * 1600px on the long edge at JPEG 0.8 lands around 150–400 KB for a document
 * photo, roughly a tenth of the raw capture. Anything the canvas cannot read
 * (a corrupt file, a format the browser does not decode) rejects rather than
 * silently attaching nothing.
 */
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.8;

export async function compressPhoto(file: File): Promise<string> {
    const bitmap = await createImageBitmap(file);
    try {
        const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
        const width = Math.round(bitmap.width * scale);
        const height = Math.round(bitmap.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas 2d unavailable');
        ctx.drawImage(bitmap, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    } finally {
        bitmap.close();
    }
}
