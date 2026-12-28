import { describe, expect, it } from 'vitest';
import { revisar } from '../../scripts/app-compartir-gate.mjs';

const RN = "import { Share } from 'react-native';\n";
describe('gate:app-compartir', () => {
    it('caza un archivo por Share.share, también con otro nombre o con el objeto aparte', () => {
        expect(revisar(`${RN}Share.share({ url: f.uri, title: 'x' });`)).toHaveLength(1);
        expect(revisar(`${RN}Share.share({ message: 'x', url });`)).toHaveLength(1);
        expect(revisar(`${RN}Share.share(datos);`)).toHaveLength(1);
        expect(revisar(`${RN}Share.share({ ...datos });`)).toHaveLength(1);
        expect(revisar("import { Share as S } from 'react-native';\nS.share({ url });")).toHaveLength(1);
    });
    it('caza expo-sharing suelto', () => {
        expect(revisar("import * as Sharing from 'expo-sharing';")).toHaveLength(1);
        expect(revisar("const S = require('expo-sharing');")).toHaveLength(1);
        expect(revisar("const S = await import('expo-sharing');")).toHaveLength(1);
    });
    it('deja pasar un texto o un enlace', () => {
        expect(revisar(`${RN}Share.share({ message: enlace, title: 'x' });`)).toEqual([]);
    });
});
