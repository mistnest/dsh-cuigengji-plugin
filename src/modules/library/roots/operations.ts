import {defineOperations, read, write} from '../../../platform/tools/definition.ts';

export const libraryOperations = defineOperations('library', [
  write('library.status'),
  write('library.pick'),
  write('library.inspect'),
  write('library.change'),
  write('library.restoreIndex'),
]);

export const workspaceDataOperations = defineOperations('workspace', [
  read('workbench.view'),
  write('workspace.status'),
  write('workspace.export'),
  write('workspace.preview'),
  write('workspace.import'),
]);


export const maintenanceOperations = defineOperations('maintenance', [
  read('maintenance.status'),
  write('maintenance.verify'),
], 'cuigengji_maintenance');
