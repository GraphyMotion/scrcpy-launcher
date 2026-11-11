const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scrcpy', {
    scan:           ()           => ipcRenderer.invoke('adb:scan'),
    scanSubnet:     ()           => ipcRenderer.invoke('adb:scan-subnet'),
    connect:        (ip, port)   => ipcRenderer.invoke('adb:connect', { ip, port }),
    promoteWifi:    (serial)     => ipcRenderer.invoke('adb:promote-wifi', serial),
    disconnectAll:  ()           => ipcRenderer.invoke('adb:disconnect-all'),
    listDisplays:   (serial)     => ipcRenderer.invoke('scrcpy:list-displays', serial),
    launch:         (data)       => ipcRenderer.invoke('scrcpy:launch', data),
    getProfile:     (key)        => ipcRenderer.invoke('profiles:get', key),
    saveProfile:    (key, p)     => ipcRenderer.invoke('profiles:save', { serial: key, profile: p }),
    getLogs:        ()           => ipcRenderer.invoke('log:get'),
    clearLogs:      ()           => ipcRenderer.invoke('log:clear'),
    onDevicesUpdate: (cb)        => ipcRenderer.on('devices:update', (_, data) => cb(data)),
    onScrcpyExit:    (cb)        => ipcRenderer.on('scrcpy:exit', (_, data) => cb(data)),
});
