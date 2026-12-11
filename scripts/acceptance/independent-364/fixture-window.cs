// Independent #364 acceptance fixture: a fictional WinForms notes window.
// Different input from the author's fixture: a different toolkit (WinForms
// TextBox, not WPF), a different title and different invented content.
// It renders invented text only and writes a ready marker with its own pid.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

internal static class QuillDraft
{
    private const string Title = "Quill Draft - fictional notes";

    [STAThread]
    private static void Main(string[] args)
    {
        string dir = args.Length > 0 && !string.IsNullOrWhiteSpace(args[0]) ? args[0] : ".";
        var form = new Form
        {
            Text = Title,
            StartPosition = FormStartPosition.Manual,
            Location = new Point(20, 20),
            Size = new Size(960, 400),
            TopMost = false,
            BackColor = Color.White
        };
        var text = new TextBox
        {
            Multiline = true,
            ReadOnly = true,
            Dock = DockStyle.Fill,
            Font = new Font("Consolas", 12f),
            BackColor = Color.White,
            ForeColor = Color.Black,
            BorderStyle = BorderStyle.None,
            Text = string.Join(Environment.NewLine, new[]
            {
                "Quill Draft - fictional notes",
                "",
                "Paper boat festival plan (invented):",
                "  1. Fold twelve paper boats from blue cardstock.",
                "  2. Paint a paper moon on the largest sail.",
                "  3. Launch the fleet across the kitchen table at noon.",
                "",
                "Fictional ledger:",
                "  Lantern tokens : 14",
                "  Ribbon spools  : 3",
                "  Empty jam jars : 27",
                "",
                "Imaginary reminder: water the plastic fern."
            })
        };
        form.Controls.Add(text);
        form.Shown += (sender, e) =>
        {
            string marker = "{\"pid\":" + Process.GetCurrentProcess().Id + ",\"title\":\"" + Title + "\"}";
            File.WriteAllText(Path.Combine(dir, "ready.json"), marker);
        };
        Application.Run(form);
    }
}
