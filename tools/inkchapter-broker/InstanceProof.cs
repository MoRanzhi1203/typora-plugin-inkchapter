using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// Local connector only. Neither a key handle nor private key bytes enter the renderer or MCP protocol.
internal static class InstanceProof
{
    static readonly CngProvider Provider = CngProvider.MicrosoftSoftwareKeyStorageProvider;
    static CngKey Open(string name)
    {
        if (CngKey.Exists(name, Provider)) return CngKey.Open(name, Provider);
        // Never overwrite a key if another window has initialized the instance concurrently.
        try
        {
            return CngKey.Create(CngAlgorithm.ECDsaP256, name, new CngKeyCreationParameters {
                Provider = Provider, ExportPolicy = CngExportPolicies.None, KeyUsage = CngKeyUsages.Signing
            });
        }
        catch (CryptographicException) { return CngKey.Open(name, Provider); }
    }

    public static void Write(string instance, string digest)
    {
        if (!Regex.IsMatch(instance, @"\A[a-f0-9]{32}\z") || !Regex.IsMatch(digest, @"\A[a-f0-9]{64}\z"))
            throw new ArgumentException();
        using var key = Open("InkChapter.Instance.v1." + instance);
        if (key.Algorithm != CngAlgorithm.ECDsaP256 || key.ExportPolicy != CngExportPolicies.None || key.IsMachineKey ||
            key.KeyUsage != CngKeyUsages.Signing) throw new CryptographicException();
        using var signer = new ECDsaCng(key);
        var challenge = Encoding.ASCII.GetBytes("InkChapter/instance/v1:" + instance + ":" + digest);
        var signature = signer.SignData(challenge, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        Console.Write(Convert.ToBase64String(signer.ExportSubjectPublicKeyInfo()) + "." + Convert.ToBase64String(signature));
    }
}
