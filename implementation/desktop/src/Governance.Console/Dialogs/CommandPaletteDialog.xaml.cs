using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Governance.Console.ViewModels;

namespace Governance.Console.Dialogs;

public partial class CommandPaletteDialog : Window
{
    private readonly IReadOnlyList<CommandPaletteItem> _allItems;
    public CommandPaletteItem? SelectedCommand { get; private set; }

    public CommandPaletteDialog(IReadOnlyList<CommandPaletteItem> items)
    {
        InitializeComponent();
        _allItems = items;
        CommandList.ItemsSource = _allItems;
        if (_allItems.Count > 0) CommandList.SelectedIndex = 0;
        Loaded += (_, _) => SearchBox.Focus();
    }

    private void OnSearchChanged(object sender, TextChangedEventArgs e)
    {
        var q = SearchBox.Text.Trim();
        var filtered = string.IsNullOrEmpty(q)
            ? _allItems
            : _allItems.Where(i => i.Label.Contains(q, StringComparison.OrdinalIgnoreCase) || i.Hint.Contains(q, StringComparison.OrdinalIgnoreCase)).ToList();
        CommandList.ItemsSource = filtered;
        if (filtered.Count > 0) CommandList.SelectedIndex = 0;
    }

    private void AcceptSelection()
    {
        if (CommandList.SelectedItem is CommandPaletteItem item)
        {
            SelectedCommand = item;
            DialogResult = true;
            Close();
        }
    }

    private void OnListDoubleClick(object sender, MouseButtonEventArgs e) => AcceptSelection();

    private void OnListKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) AcceptSelection();
    }

    private void OnWindowKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            DialogResult = false;
            Close();
        }
        else if (e.Key == Key.Enter && SearchBox.IsFocused)
        {
            AcceptSelection();
        }
    }
}
