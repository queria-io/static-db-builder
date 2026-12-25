// The parts of @journeyapps/wa-sqlite that the engine uses and that the package ships without types.
declare module "@journeyapps/wa-sqlite/dist/wa-sqlite-async.mjs" {
  const factory: (options?: object) => Promise<object>;
  export default factory;
}
declare module "@journeyapps/wa-sqlite/src/FacadeVFS.js" {
  export class FacadeVFS {
    constructor(name: string, module: object);
    name: string;
  }
}
