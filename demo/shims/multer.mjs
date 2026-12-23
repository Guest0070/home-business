import { Buffer } from 'buffer';
export default function multer({ limits = {}, fileFilter } = {}) {
  return { single: () => (req, _res, next) => {
    const given = req.demoFile;
    if (!given) return next();
    const file = { originalname: given.name, mimetype: given.type, size: given.data.byteLength, buffer: Buffer.from(given.data) };
    if (file.size > (limits.fileSize || Infinity)) return next(Object.assign(new Error('File too large'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' }));
    const accept = (error, ok) => { if (error) return next(error); if (ok) req.file = file; return next(); };
    return fileFilter ? fileFilter(req, file, accept) : accept(null, true);
  } };
}
multer.memoryStorage = () => ({});
