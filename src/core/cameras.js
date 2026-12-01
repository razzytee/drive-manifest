'use strict';
// Friendly names for cameras that record a model code instead of the name people use,
// e.g. Sony writes "ILCE-7SM3" for the a7S III. Used for display and so searches like
// camera:a7siii, camera:a7s3 or camera:fx6 find the footage.
const ALIASES = {
  // Sony cinema line
  'ILME-FX6V': 'FX6', 'ILME-FX6VK': 'FX6', 'ILME-FX6T': 'FX6', 'ILME-FX6TK': 'FX6',
  'PXW-FX9': 'FX9', 'ILME-FX9': 'FX9', 'ILME-FX3': 'FX3', 'ILME-FX3A': 'FX3', 'ILME-FX30': 'FX30',
  'ILME-FX2': 'FX2', 'ILME-FR7': 'FR7', 'MPC-2610': 'VENICE', 'MPC-3610': 'VENICE 2', 'MPC-3626': 'VENICE 2', 'MPC-3628': 'VENICE 2',
  'PXW-FS7': 'FS7', 'PXW-FS7M2': 'FS7 II', 'PXW-FS5': 'FS5', 'PXW-FS5M2': 'FS5 II', 'ILME-BURANO': 'BURANO',
  // Sony Alpha
  'ILCE-1': 'a1', 'ILCE-1M2': 'a1 II', 'ILCE-9': 'a9', 'ILCE-9M2': 'a9 II', 'ILCE-9M3': 'a9 III',
  'ILCE-7': 'a7', 'ILCE-7M2': 'a7 II', 'ILCE-7M3': 'a7 III', 'ILCE-7M4': 'a7 IV', 'ILCE-7M5': 'a7 V',
  'ILCE-7S': 'a7S', 'ILCE-7SM2': 'a7S II', 'ILCE-7SM3': 'a7S III',
  'ILCE-7R': 'a7R', 'ILCE-7RM2': 'a7R II', 'ILCE-7RM3': 'a7R III', 'ILCE-7RM3A': 'a7R III', 'ILCE-7RM4': 'a7R IV', 'ILCE-7RM4A': 'a7R IV', 'ILCE-7RM5': 'a7R V',
  'ILCE-7C': 'a7C', 'ILCE-7CM2': 'a7C II', 'ILCE-7CR': 'a7CR',
  'ILCE-6100': 'a6100', 'ILCE-6400': 'a6400', 'ILCE-6500': 'a6500', 'ILCE-6600': 'a6600', 'ILCE-6700': 'a6700',
  'ZV-E1': 'ZV-E1', 'ZV-E10': 'ZV-E10', 'ZV-E10M2': 'ZV-E10 II',
  // Panasonic Lumix
  'DC-GH5': 'GH5', 'DC-GH5S': 'GH5S', 'DC-GH5M2': 'GH5 II', 'DC-GH6': 'GH6', 'DC-GH7': 'GH7',
  'DC-S1': 'S1', 'DC-S1R': 'S1R', 'DC-S1H': 'S1H', 'DC-S5': 'S5', 'DC-S5M2': 'S5 II', 'DC-S5M2X': 'S5 IIX',
  'DC-G9': 'G9', 'DC-G9M2': 'G9 II', 'DC-BGH1': 'BGH1', 'DC-BS1H': 'BS1H',
};

const BRANDS = /^(sony|canon|panasonic|lumix|fujifilm|fuji|nikon|blackmagic|dji|gopro|apple)/;
const ROMAN = [['iii', '3'], ['ii', '2'], ['iv', '4'], ['v', '5']];

/** Loose form for matching: "α7S III", "a7s3" and "A7SIII" all become "a7s3". */
function norm(s) {
  let n = String(s).toLowerCase().replace(/α/g, 'a').replace(/[\s\-_.]/g, '').replace(BRANDS, '');
  for (const [r, d] of ROMAN) {
    if (n.endsWith(r) && /\d|[a-z]\d/.test(n.slice(0, -r.length))) { n = n.slice(0, -r.length) + d; break; }
  }
  return n;
}

const byCode = new Map(Object.entries(ALIASES).map(([code, name]) => [code.toUpperCase(), name]));

/** Friendly name for a model code, or null. */
function cameraAlias(model) {
  if (!model) return null;
  return byCode.get(String(model).trim().toUpperCase()) || null;
}

/** Model codes whose friendly name contains the search term (after loosening both). */
function modelCodesMatching(term) {
  const t = norm(term);
  if (!t) return [];
  const out = [];
  for (const [code, name] of byCode) if (norm(name).includes(t)) out.push(code);
  return out;
}

module.exports = { cameraAlias, modelCodesMatching, norm };
