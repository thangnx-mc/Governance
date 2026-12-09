using System.Windows;
using System.Windows.Media;

namespace Governance.Console.Dialogs;

public partial class ConfirmDialog : Window
{
    public ConfirmDialog(string title, string body, string meta, string confirmLabel, bool danger)
    {
        InitializeComponent();
        TitleText.Text = title;
        BodyText.Text = body;
        if (string.IsNullOrWhiteSpace(meta))
        {
            MetaBorder.Visibility = Visibility.Collapsed;
        }
        else
        {
            MetaText.Text = meta;
        }
        ConfirmBtn.Content = confirmLabel;
        ConfirmBtn.Background = danger
            ? new SolidColorBrush(Color.FromRgb(0xDC, 0x26, 0x26))
            : new SolidColorBrush(Color.FromRgb(0x3B, 0x82, 0xF6));
        ConfirmBtn.Foreground = Brushes.White;
    }

    private void OnConfirmClick(object sender, RoutedEventArgs e)
    {
        DialogResult = true;
        Close();
    }

    private void OnCancelClick(object sender, RoutedEventArgs e)
    {
        DialogResult = false;
        Close();
    }
}
