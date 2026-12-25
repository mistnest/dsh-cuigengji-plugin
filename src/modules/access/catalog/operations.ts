import {defineOperations,read,write} from '../../../platform/tools/definition.ts';
import {workspaceOperations} from '../../workspace/operations/catalog.ts';
import {petOperations} from '../../author-ui/desktop/operations.ts';
import {usageOperations} from '../../usage/reports/operations.ts';
import {libraryOperations, workspaceDataOperations, maintenanceOperations} from '../../library/roots/operations.ts';
import {externalOperations} from '../../collaboration/grants/operations.ts';

export const OPERATIONS = Object.freeze([
  ...defineOperations('updates',[read('updates.status'),read('updates.check'),read('updates.notes'),write('updates.apply'),write('updates.cancel')]),
  ...workspaceOperations,
  ...petOperations,
  ...defineOperations('standalone',[write('standalone.open')]),
  ...defineOperations('composer',[write('composer.quote.push'),read('composer.quote.pull')]),
  ...usageOperations,
  ...libraryOperations,
  ...workspaceDataOperations,
  ...maintenanceOperations,
  ...externalOperations,
]);
