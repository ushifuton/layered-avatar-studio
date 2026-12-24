// Usage: npm run pack-model -- models/tenshi
import { packModel } from '../src/server/pack-model.ts';

const dir = process.argv[2] ?? 'models/tenshi';
packModel(dir, console.log);
