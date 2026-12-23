import { createContext } from 'react';

// Si la lectura falló, un 0 miente: «Sin sello 0» se lee como «todo sellado».
// `CarrilCards fallo={…}` lo dice una vez y cada `StatCard` pinta «—».
export const FalloDeTarjetas = createContext(false);
