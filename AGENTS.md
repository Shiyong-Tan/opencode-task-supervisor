# TaskSupervisor development rules

## Development file location

- Create all files for TaskSupervisor development only inside
  `D:\0.Code\OpencodeTaskSupervisor`.
- This includes source, documentation, temporary scripts, logs, test data, caches,
  browser profiles, build outputs, and release packages. Configure temporary
  directories for development commands and their child processes inside this
  repository (for example, `.lab/tmp`).
- Do not create development files in sibling directories, external temporary
  directories, or a separate checkout/worktree outside this repository.
- OpenCodeGUI development files belong only inside `D:\0.Code\OpenCodeGUI`;
  keep each project's files in its own repository.
- An exception requires an explicit user instruction authorizing the outside path.
