using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Governance.Console.Services;

public sealed record ConsolePreferences(
    [property: JsonPropertyName("isDarkTheme")] bool IsDarkTheme = true);

public interface IConsolePreferencesStore
{
    ConsolePreferences Load();
    void Save(ConsolePreferences prefs);
}

public sealed class ConsolePreferencesStore : IConsolePreferencesStore
{
    private readonly string _prefsPath;

    public ConsolePreferencesStore(string? prefsPath = null)
    {
        if (!string.IsNullOrWhiteSpace(prefsPath))
        {
            _prefsPath = prefsPath;
        }
        else
        {
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            _prefsPath = Path.Combine(localAppData, "Governance", "console", "prefs.json");
        }
    }

    public ConsolePreferences Load()
    {
        try
        {
            if (!File.Exists(_prefsPath)) return new ConsolePreferences(IsDarkTheme: true);
            var raw = File.ReadAllText(_prefsPath, Encoding.UTF8);
            var parsed = JsonSerializer.Deserialize<ConsolePreferences>(raw);
            return parsed ?? new ConsolePreferences(IsDarkTheme: true);
        }
        catch
        {
            return new ConsolePreferences(IsDarkTheme: true);
        }
    }

    public void Save(ConsolePreferences prefs)
    {
        try
        {
            var dir = Path.GetDirectoryName(_prefsPath);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            var json = JsonSerializer.Serialize(prefs, new JsonSerializerOptions { WriteIndented = true }) + "\n";
            var tmp = $"{_prefsPath}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp";
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            File.Move(tmp, _prefsPath, overwrite: true);
        }
        catch
        {
            // Non-secret UI preferences must never block or crash the application.
        }
    }
}
