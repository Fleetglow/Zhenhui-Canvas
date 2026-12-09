export async function createZipArchive(files) {
  const { zip } = await import('fflate');
  return new Promise((resolve, reject) => {
    zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data));
  });
}

export async function createZipBlob(files, signal) {
  const { Zip, ZipPassThrough } = await import('fflate');
  const chunks = [];
  let size = 0;
  let count = 0;
  const tooLarge = () => new Error('图片太多或文件过大，请分批下载');
  const archive = new Zip((error, chunk) => {
    if (error) throw error;
    size += chunk.length;
    if (size >= 0xffffffff) throw tooLarge();
    chunks.push(new Blob([chunk]));
  });
  try {
    for await (const [name, blob] of files) {
      if (++count >= 0xffff || size + blob.size >= 0xffffffff) throw tooLarge();
      const entry = new ZipPassThrough(name);
      archive.add(entry);
      // 逐块打包，避免同时保留整批输入和合并后的字节数组。
      for await (const chunk of blob.stream()) {
        signal?.throwIfAborted();
        entry.push(chunk);
      }
      entry.push(new Uint8Array(), true);
    }
    signal?.throwIfAborted();
    archive.end();
    return new Blob(chunks, { type: 'application/zip' });
  } finally {
    archive.terminate();
  }
}
