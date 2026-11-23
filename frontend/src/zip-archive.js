export async function createZipArchive(files) {
  const { zip } = await import('fflate');
  return new Promise((resolve, reject) => {
    zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data));
  });
}
