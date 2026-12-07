// "folder" passes only for a child folder inside the spawner's.
permit (principal is SpawnAgent, action == Action::"spawn.limit", resource is SpawnChild)
when { resource.use != "folder" || resource.folderInside };
