using System.Globalization;
using System.Windows;
using System.Windows.Data;
using System.Windows.Input;
using Governance.Client;
using Governance.Console.Dialogs;
using Governance.Console.ViewModels;

namespace Governance.Console;

public sealed class InverseBoolToVisibilityConverter : IValueConverter
{
    public object Convert(object value, Type targetType, object parameter, CultureInfo culture) =>
        value is true ? Visibility.Collapsed : Visibility.Visible;

    public object ConvertBack(object value, Type targetType, object parameter, CultureInfo culture) =>
        throw new NotSupportedException();
}

public sealed class EnumToVisibilityConverter : IValueConverter
{
    public object Convert(object value, Type targetType, object parameter, CultureInfo culture)
    {
        if (value is null || parameter is null) return Visibility.Collapsed;
        return string.Equals(value.ToString(), parameter.ToString(), StringComparison.OrdinalIgnoreCase)
            ? Visibility.Visible
            : Visibility.Collapsed;
    }

    public object ConvertBack(object value, Type targetType, object parameter, CultureInfo culture) =>
        throw new NotSupportedException();
}

public sealed class NonEmptyToVisibilityConverter : IValueConverter
{
    public object Convert(object value, Type targetType, object parameter, CultureInfo culture) =>
        value switch
        {
            string s when !string.IsNullOrWhiteSpace(s) => Visibility.Visible,
            int n when n > 0 => Visibility.Visible,
            _ => Visibility.Collapsed
        };

    public object ConvertBack(object value, Type targetType, object parameter, CultureInfo culture) =>
        throw new NotSupportedException();
}

public partial class MainWindow : Window, IConfirmationService, IClipboardService
{
    private readonly string? _runtimeDir;
    private readonly GovernanceAuthClient _authClient = new();
    private readonly GovernanceApiClient _apiClient;
    private readonly ConsoleViewModel _vm;
    private ConsoleActivationChannel? _activationChannel;
    private bool _closingForQuit;

    public MainWindow(string? runtimeDir = null)
    {
        _runtimeDir = runtimeDir;
        _apiClient = new GovernanceApiClient(_authClient);
        _vm = new ConsoleViewModel(
            _apiClient,
            this,
            this,
            dark => ((App)Application.Current).ApplyTheme(dark),
            () => { _closingForQuit = true; });
        DataContext = _vm;

        InitializeComponent();
        Loaded += OnLoadedAsync;
        Closing += OnClosingAsync;
    }

    private async void OnLoadedAsync(object sender, RoutedEventArgs e)
    {
        var runtimeHash = GovernanceRuntimePaths.ComputeRuntimeHash(_runtimeDir);
        _activationChannel = new ConsoleActivationChannel(runtimeHash, "console");
        _activationChannel.StartListening(action =>
        {
            return Dispatcher.InvokeAsync(() =>
            {
                if (action == "ACTIVATE_CONSOLE")
                {
                    if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                    Show();
                    Activate();
                    Topmost = true;
                    Topmost = false;
                    Focus();
                }
                else if (action == "QUIT_ALL")
                {
                    _closingForQuit = true;
                    Close();
                }
            }).Task;
        });

        var lockPath = GovernanceRuntimePaths.GetLockFilePath(_runtimeDir);
        var lockInfo = GovernanceRuntimePaths.ReadLockFile(lockPath);
        if (lockInfo is not null)
        {
            _authClient.ConfigureTarget(lockInfo.ServerPort, lockInfo.PipePath, lockInfo.ServerPid);
            try
            {
                await _authClient.AuthenticateAsync(lockInfo.PipePath, lockInfo.ServerPort, lockInfo.ServerPid);
            }
            catch
            {
                // Falls through to authenticated=false manual bootstrap panel without weakening auth.
            }
        }

        await _vm.RefreshCurrentViewAsync(forceRefresh: false);
    }

    private async void OnClosingAsync(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        _activationChannel?.Dispose();
        if (!_closingForQuit && _authClient.IsAuthenticated)
        {
            // Closing Owner Console window revokes ONLY this Console's session; Host, BFF, Companion, and Broker stay alive.
            await _authClient.LogoutAsync();
        }
        _apiClient.Dispose();
        _authClient.Dispose();
    }

    public Task<bool> ConfirmAsync(string title, string body, string meta, string confirmLabel = "Confirm", bool danger = false)
    {
        var dlg = new ConfirmDialog(title, body, meta, confirmLabel, danger) { Owner = this };
        return Task.FromResult(dlg.ShowDialog() == true);
    }

    public void SetText(string text) => Clipboard.SetText(text ?? string.Empty);

    private void OnNavOverviewClick(object sender, RoutedEventArgs e) => _ = _vm.SwitchViewAsync(ConsoleViewSection.Overview);
    private void OnNavServicesClick(object sender, RoutedEventArgs e) => _ = _vm.SwitchViewAsync(ConsoleViewSection.Services);
    private void OnNavActivityClick(object sender, RoutedEventArgs e) => _ = _vm.SwitchViewAsync(ConsoleViewSection.Activity);
    private void OnNavSecurityClick(object sender, RoutedEventArgs e) => _ = _vm.SwitchViewAsync(ConsoleViewSection.Security);
    private void OnNavDiagnosticsClick(object sender, RoutedEventArgs e) => _ = _vm.SwitchViewAsync(ConsoleViewSection.Diagnostics);
    private void OnTasksTabClick(object sender, RoutedEventArgs e) => _vm.ActiveActivityTab = 0;
    private void OnEventsTabClick(object sender, RoutedEventArgs e) => _vm.ActiveActivityTab = 1;
    private void OnToggleThemeClick(object sender, RoutedEventArgs e) => _vm.ToggleTheme();
    private void OnCopyTelemetryClick(object sender, RoutedEventArgs e) => _vm.CopyTelemetry();

    private async void OnManualUnlockClick(object sender, RoutedEventArgs e)
    {
        var code = BootstrapCodeBox.Password;
        BootstrapCodeBox.Clear();
        await _vm.UnlockWithBootstrapCodeAsync(code);
    }

    private void OnOpenCommandPaletteClick(object sender, RoutedEventArgs e) => OpenCommandPalette();

    private void OpenCommandPalette()
    {
        var dlg = new CommandPaletteDialog(_vm.GetCommandPaletteItems()) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.SelectedCommand is not null)
        {
            _ = dlg.SelectedCommand.Run();
        }
    }

    private void OnWindowKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.K && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)
        {
            e.Handled = true;
            OpenCommandPalette();
        }
    }
}
