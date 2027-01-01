// The guide page: takes the circuit handed over by the studio or opened as a file, and shows it as sheets to print.
import { kineticMountedPartTypes } from '../build-transfer.ts';
import { APP_NAME } from '../brand.ts';
import { FullBuildRunner } from '../build-run.ts';
import { createMeshLoader, loadCatalog } from '../parts-library.ts';
import { headerMeshIdsForSpec } from '../shelf/headers.ts';
import { MAX_SPEC_FILE_BYTES, parseAndValidateSpecText } from '../spec-validate.ts';
import { chaptersOf } from './contents.ts';
import { designOf, placeParts, type Design } from './design.ts';
import './guide.css';
import { GUIDE_BUILT_KEY, GUIDE_SPEC_KEY, unpackGuideBuilt } from './handover.ts';
import { assemblyOf } from './order.ts';
import { wireDiameter } from './pieces.ts';
import { layOut, PAPERS, type PaperName } from './sheets.ts';
import { circuitTitle } from './words.ts';

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const errorBox = find('#error'), sheets = find('#sheets'), paperChoice = find<HTMLSelectElement>('#paper'), printButton = find<HTMLButtonElement>('#print'), printRealOnlyButton = find<HTMLButtonElement>('#print-real-only'), pageRule = find('#page-size');

function fail(reason: unknown) {
  errorBox.hidden = false; errorBox.textContent = `Something broke: ${reason instanceof Error ? reason.message : String(reason)}`;
  sheets.replaceChildren(); printButton.disabled = true; printRealOnlyButton.disabled = true;                    // half a guide must not be printed
  console.error(reason);
}
addEventListener('error', event => fail(event.error ?? event.message));
addEventListener('unhandledrejection', event => fail(event.reason));

async function get(address: string): Promise<Response> {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`Could not load ${address} (${response.status}).`);
  return response;
}

let design: Design | undefined;
let designWeakMessages: string[] | undefined;
let openToken = 0;
const fullBuilds = new FullBuildRunner();
const catalog = await loadCatalog(get), { meshes, ensureMeshes } = createMeshLoader(catalog, get), parts = catalog.metas;

let showToken = 0;

async function show() {
  if (!design) return;
  const token = ++showToken;
  printButton.disabled = true;
  printRealOnlyButton.disabled = true;
  const paper = paperChoice.value as PaperName, forbidden = design.problems.length > 0, title = circuitTitle(design.spec);
  pageRule.textContent = `@page { size: ${PAPERS[paper].cssName}; margin: 0; }`;
  document.title = `${forbidden ? 'DO NOT BUILD, ' : ''}${title} — ${APP_NAME} bend and solder guide`;
  await layOut(
    sheets,
    title,
    chaptersOf(design, assemblyOf(design, parts), parts, paper, designWeakMessages),
    paper,
    forbidden,
    () => token !== showToken,
  );
  if (token === showToken) {
    printButton.disabled = false;
    printRealOnlyButton.disabled = false;
  }
}

async function open(text: string, handedBuiltRaw: string | null = null) {
  errorBox.hidden = true; find('#empty').hidden = true;
  printButton.disabled = true;
  printRealOnlyButton.disabled = true;
  const token = ++openToken;
  const spec = parseAndValidateSpecText(text, catalog);
  await ensureMeshes([...spec.parts.map(part => part.type), ...kineticMountedPartTypes(spec), ...headerMeshIdsForSpec(spec, parts)]);
  if (token !== openToken) return;
  const placed = placeParts(spec, parts, meshes);
  const handedBuilt = unpackGuideBuilt(placed, handedBuiltRaw);
  const builtResult = await fullBuilds.run(placed, parts, meshes, {
    guideWireDia: wireDiameter(placed),
    ...(handedBuilt ? { prebuilt: handedBuilt } : {}),
  });
  if (token !== openToken || !builtResult) return;
  design = designOf(placed, parts, meshes, handedBuilt ?? builtResult.built);
  designWeakMessages = builtResult.weakMessages;
  await show();
}

paperChoice.value = /^(en-US|en-CA|es-MX)/.test(navigator.language) ? 'letter' : 'a4';
paperChoice.onchange = () => { show().catch(fail); };
printButton.onclick = () => {
  document.body.classList.remove('real-size-only');
  print();
};
printRealOnlyButton.onclick = () => {
  document.body.classList.toggle('real-size-only');
  printRealOnlyButton.setAttribute('aria-pressed', String(document.body.classList.contains('real-size-only')));
  if (document.body.classList.contains('real-size-only')) print();
};
addEventListener('afterprint', () => {
  document.body.classList.remove('real-size-only');
  printRealOnlyButton.setAttribute('aria-pressed', 'false');
});
find<HTMLInputElement>('#open').onchange = async event => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  if (file.size === 0) { fail(new Error('That file is empty. Choose a saved circuit .json file.')); return; }
  if (file.size > MAX_SPEC_FILE_BYTES) { fail(new Error(`That file is too large to be a circuit file (${(file.size / (1024 * 1024)).toFixed(1)} MB; limit is 1 MB).`)); return; }
  await open(await file.text());
};

const handedOver = sessionStorage.getItem(GUIDE_SPEC_KEY);
const handedBuiltRaw = sessionStorage.getItem(GUIDE_BUILT_KEY);
if (handedOver) await open(handedOver, handedBuiltRaw); else find('#empty').hidden = false;
