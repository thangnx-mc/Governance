using System.Windows;

namespace Governance.Console;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        string? runtimeDir = null;
        for (var i = 0; i < e.Args.Length; i++)
        {
            if (e.Args[i] == "--runtime-dir" && i + 1 < e.Args.Length)
            {
                runtimeDir = e.Args[++i];
            }
        }
        var win = new MainWindow(runtimeDir);
        win.Show();
    }

    public void ApplyTheme(bool dark)
    {
        var dict = new ResourceDictionary
        {
            Source = new Uri(dark ? "Themes/DarkTheme.xaml" : "Themes/LightTheme.xaml", UriKind.Relative)
        };
        Resources.MergedDictionaries.Clear();
        Resources.MergedDictionaries.Add(dict);
    }
}
