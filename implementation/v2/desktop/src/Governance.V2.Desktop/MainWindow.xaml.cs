using System.Windows;
using System.Windows.Controls;
using Governance.V2.CoreClient.Models;
using Governance.V2.CoreClient.ViewModels;

namespace Governance.V2.Desktop;

public partial class MainWindow : Window
{
    private readonly WorkspaceViewModel _vm;

    public MainWindow(WorkspaceViewModel vm)
    {
        InitializeComponent();
        _vm = vm;
        DataContext = _vm;
    }

    private void OnNavDashboard(object sender, RoutedEventArgs e) => _vm.ActiveSection = WorkspaceSection.Dashboard;
    private void OnNavProjects(object sender, RoutedEventArgs e) => _vm.ActiveSection = WorkspaceSection.Projects;

    private async void OnNavDocuments(object sender, RoutedEventArgs e)
    {
        _vm.ActiveSection = WorkspaceSection.Documents;
        await _vm.LoadSelectedProjectDocsAsync();
    }

    private async void OnNavTasks(object sender, RoutedEventArgs e)
    {
        _vm.ActiveSection = WorkspaceSection.Tasks;
        await _vm.SafeRefreshTasksAsync();
    }

    private async void OnNavEvidence(object sender, RoutedEventArgs e)
    {
        _vm.ActiveSection = WorkspaceSection.Evidence;
        await _vm.SafeRefreshEvidenceAsync();
    }

    private async void OnNavMcpStatus(object sender, RoutedEventArgs e)
    {
        _vm.ActiveSection = WorkspaceSection.McpStatus;
        await _vm.SafeRefreshMcpStatusAsync();
    }

    private async void OnNavActivity(object sender, RoutedEventArgs e)
    {
        _vm.ActiveSection = WorkspaceSection.Activity;
        await _vm.SafeRefreshActivityAsync();
    }

    private async void OnRefreshAll(object sender, RoutedEventArgs e) => await _vm.InitializeWorkspaceAsync();

    private async void OnRegisterProject(object sender, RoutedEventArgs e) => await _vm.RegisterProjectAsync();

    private async void OnOpenProjectDocs(object sender, RoutedEventArgs e)
    {
        _vm.ActiveSection = WorkspaceSection.Documents;
        await _vm.LoadSelectedProjectDocsAsync();
    }

    private async void OnReloadDocs(object sender, RoutedEventArgs e) => await _vm.LoadSelectedProjectDocsAsync();

    private async void OnDocSelectionChanged(object sender, SelectionChangedEventArgs e)
        => await _vm.ReadSelectedDocumentAsync();

    private async void OnApproveTask(object sender, RoutedEventArgs e)
    {
        if (_vm.SelectedInboxTask is null) return;
        var confirm = MessageBox.Show(
            this,
            $"Approve Task '{_vm.SelectedInboxTask.TaskId}' for execution?",
            "Owner Approval Confirmation",
            MessageBoxButton.YesNo,
            MessageBoxImage.Question);
        await _vm.ApproveSelectedInboxTaskAsync(confirm == MessageBoxResult.Yes);
    }

    private async void OnRejectTask(object sender, RoutedEventArgs e)
    {
        if (_vm.SelectedInboxTask is null) return;
        var confirm = MessageBox.Show(
            this,
            $"Reject Task '{_vm.SelectedInboxTask.TaskId}'?",
            "Owner Rejection Confirmation",
            MessageBoxButton.YesNo,
            MessageBoxImage.Warning);
        await _vm.RejectSelectedInboxTaskAsync(confirm == MessageBoxResult.Yes, _vm.RejectionReason);
    }

    private async void OnEvidenceFilterChanged(object sender, SelectionChangedEventArgs e)
        => await _vm.SafeRefreshEvidenceAsync();

    private async void OnRefreshEvidence(object sender, RoutedEventArgs e)
        => await _vm.SafeRefreshEvidenceAsync();

    private async void OnEnrollOwnerSid(object sender, RoutedEventArgs e)
    {
        await _vm.LoadOwnerPreviewAsync();
        if (_vm.OwnerPreview is null) return;
        if (_vm.OwnerPreview.AlreadyEnrolled)
        {
            MessageBox.Show(
                this,
                $"Owner SID already enrolled:\nAccount: {_vm.OwnerPreview.Account}\nSID: {_vm.OwnerPreview.Sid}",
                "Owner SID Status",
                MessageBoxButton.OK,
                MessageBoxImage.Information);
            return;
        }
        var confirm = MessageBox.Show(
            this,
            $"Enroll current Windows account as Owner approval principal?\n\nAccount: {_vm.OwnerPreview.Account}\nSID: {_vm.OwnerPreview.Sid}\n\nNote: {_vm.OwnerPreview.TrustLimitation}",
            "Confirm Owner SID Enrollment",
            MessageBoxButton.YesNo,
            MessageBoxImage.Question);
        await _vm.EnrollOwnerSidAsync(confirm == MessageBoxResult.Yes);
    }
}
