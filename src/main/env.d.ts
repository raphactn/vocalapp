/** electron-vite copia o arquivo para a saída e entrega o caminho absoluto. */
declare module '*?asset' {
  const path: string
  export default path
}
