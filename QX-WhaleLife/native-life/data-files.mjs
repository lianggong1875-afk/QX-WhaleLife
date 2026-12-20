import { fileURLToPath } from 'node:url';

// 文件名属于已安装的数据格式，模块改名不移动 SQLite 及其日志。
const local = name => fileURLToPath(new URL('../../' + name, import.meta.url));

export const databases = {
  world: local('qx-world-v06.sqlite'),
  review: local('qx-reviewed-memory.sqlite'),
  evidence: local('qx-evidence-v06.sqlite'),
  tools: local('qx-specialties-v06.sqlite'),
  home: local('qx-home-v10.sqlite'),
  planner: local('qx-planner-v07.sqlite'),
  plannerModels: local('qx-planner-models-v07.sqlite'),
  exchange: local('qx-task-exchange-v07.sqlite'),
  registry: local('qx-registry-v10.sqlite'),
  vectors: local('qx-vectors-v07.sqlite'),
  semantic: local('qx-semantic-preferences-v07.sqlite'),
};
