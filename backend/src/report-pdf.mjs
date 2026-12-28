import { readFileSync } from 'node:fs';
import { NodeCompiler } from '@myriaddreamin/typst-ts-node-compiler';

const template = readFileSync(new URL('./report.typ', import.meta.url), 'utf8');
const compiler = NodeCompiler.create();
const data = readFileSync(0, 'utf8');
const bytes = compiler.pdf({ mainFileContent: template, inputs: { data } });
process.stdout.write(bytes);
