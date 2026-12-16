// Compression légère des photos prises au téléphone avant envoi.
// Une photo de téléphone moderne fait 3 à 12 Mo ; redimensionnée à 1600 px et qualité 0,8
// elle tombe sous ~0,5 Mo, ce qui suffit pour une preuve visuelle et garde les sauvegardes légères.
// Les fichiers non-image (PDF, STL, CAO) sont renvoyés tels quels.
const MAX_SIDE = 1600;
const QUALITY = 0.8;

export async function compressImageFile(file) {
  try {
    if (!file || !/^image\/(jpeg|jpg|png|webp)$/i.test(file.type || '')) return file;
    if (file.size <= 500 * 1024) return file; // déjà légère
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) return file;
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
    if (!blob || blob.size >= file.size) return file;
    const name = String(file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg' });
  } catch {
    return file; // en cas de souci, on envoie l'original : jamais bloquant
  }
}
