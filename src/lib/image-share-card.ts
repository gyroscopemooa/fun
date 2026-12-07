/** Render the finished image and the public ManyTool address as a portable JPEG. */
export async function createImageShareCard(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const context = canvas.getContext('2d');
  try {
    if (!context) throw new Error('Image card canvas unavailable');
    context.fillStyle = '#0f172a';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const scale = Math.min(1008 / bitmap.width, 1152 / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    context.drawImage(bitmap, (canvas.width - width) / 2, 36 + (1152 - height) / 2, width, height);

    context.fillStyle = '#ffffff';
    context.font = '700 48px sans-serif';
    context.fillText('ManyTool', 48, 1284);
    context.fillStyle = '#cbd5e1';
    context.font = '400 39px sans-serif';
    context.textAlign = 'right';
    context.fillText('manytool.net', 1032, 1284);
  } finally {
    bitmap.close();
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Image card export failed'));
    }, 'image/jpeg', 0.92);
  });
}
