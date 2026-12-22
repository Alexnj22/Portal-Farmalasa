// Un identificador imposible de adivinar, del generador seguro del sistema. La
// app instalada ya lo trae (expo-modules-core): no hace falta otra librería ni
// compilar. Si no está, lanza: nunca se cambia por Math.random.
import { uuid } from 'expo-modules-core';

export const idSeguro = () => uuid.v4();
