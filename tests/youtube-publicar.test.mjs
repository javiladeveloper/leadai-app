import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  faltaParaPublicar, faltaParaYouTube, chequeosDeYouTube, chequeosDeHistoria,
} from '../lib/carrusel-media.ts';

test('nada viene elegido: pide título, visibilidad y si es para niños', () => {
  assert.equal(faltaParaYouTube({ titulo: '', privacidad: '', paraNinos: null }).length, 3);
  // El servidor quita < y >: un título hecho solo de eso queda vacío.
  assert.equal(faltaParaYouTube({ titulo: ' <> ', privacidad: 'public', paraNinos: false }).length, 1);
  assert.deepEqual(faltaParaYouTube({ titulo: 'El Niño', privacidad: 'public', paraNinos: false }), []);
});

test('YouTube solo publica videos', () => {
  assert.match(faltaParaPublicar({ texto: 'x', cantidadMedia: 0, redes: ['youtube'], programar: false, fecha: '' })[0], /YouTube/);
  assert.equal(chequeosDeYouTube({ esVideo: false })[0].nivel, 'bloqueo');
});

test('vertical o cuadrado de hasta 3 minutos es Short; lo demás solo avisa', () => {
  const v = { esVideo: true, duracionSeg: 65, ancho: 1080, alto: 1920 };
  assert.deepEqual(chequeosDeYouTube(v), []);
  assert.deepEqual(chequeosDeYouTube({ ...v, ancho: 1080, alto: 1080, duracionSeg: 180 }), []);
  assert.equal(chequeosDeYouTube({ ...v, duracionSeg: 200 })[0].nivel, 'aviso');
  assert.match(chequeosDeYouTube({ ...v, ancho: 1920, alto: 1080 })[0].texto, /video normal/);
});

test('YouTube no tiene historias, pero en "ambos" recibe su video', () => {
  const base = { redes: ['instagram', 'youtube'], cantidadMedia: 1, esVideo: true };
  assert.match(chequeosDeHistoria({ ...base, formato: 'historia' })[0].texto, /YouTube no tiene historias/);
  assert.deepEqual(chequeosDeHistoria({ ...base, formato: 'ambos' }), []);
});
