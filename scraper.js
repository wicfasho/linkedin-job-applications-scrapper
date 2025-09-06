const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const createCsvWriter = require("csv-writer").createObjectCsvWriter;

// Configuration
const CONFIG = {
  // Update this with the job applications URL
  jobUrl: process.env.JOB_URL,

  // CSV output file
  csvFile: "./linkedin_applications.csv",

  // Brave browser executable path
  // Windows: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'
  // Mac: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
  // Linux: '/usr/bin/brave-browser'
  bravePath: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",

  // User data directory (where your login session is stored)
  // This allows using your existing logged-in session
  userDataDir: "./brave-user-data",
};

// CSV writer setup
const csvWriter = createCsvWriter({
  path: CONFIG.csvFile,
  header: [
    { id: "name", title: "Name" },
    { id: "email", title: "Email" },
    { id: "phone", title: "Phone" },
  ],
});

const contactInfoForCSV = [];

function randomDelay(min = 1000, max = 3000) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.floor(Math.random() * (max - min + 1)) + min);
  });
}

async function humanMouseMove(page) {
  const viewport = page.viewportSize();
  await page.mouse.move(
    Math.random() * viewport.width,
    Math.random() * viewport.height
  );
}

async function downloadPageToHtml(page, applicantName) {
  console.log(`📋 Extracting data for: ${applicantName}`);

  try {
    // Wait for the applicant panel to load
    await page.waitForSelector(
      '[componentkey="ApplicantDetail_ApplicantDetailContent"]',
      { timeout: 5000 }
    );

    // Click on Show more details
    await page.click('p:text("Show more details")');

    // Expand Accordions
    await page.click(
      '[componentkey="AccordionInternalscreeningQuestionsState_closed"]'
    );
    await page.click(
      '[componentkey="AccordionInternalprofileInsightsState_closed"]'
    );

    // Get the complete HTML content
    const htmlContent = await page.content();
    const cleanHTML = htmlContent
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
      .replace(/<link\b[^>]*>/gi, "")
      .replace(/<meta\b[^>]*>/gi, "")
      .replace(/href\s*=\s*["'][^"']*["']/gi, "")
      .replace(
        /<div[^>]*>\s*<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>\s*<\/div>/gi,
        ""
      );

    // Use cheerio to remove the componentkey div
    const cheerio = require("cheerio");
    const $ = cheerio.load(cleanHTML);
    $('[componentkey="JOB_POSTING_ApplicantListRootContent"]').remove();
    const processedHTML = $.html();

    const htmlWithCSS = processedHTML.replace(
      /<\/head>/i,
      '  <link rel="stylesheet" href="../style/main.css">\n</head>'
    );

    const fs = require("fs");
    const path = require("path");

    const dirPath = `downloads/${applicantName}`;
    const filePath = path.join(dirPath, "profile.html");

    fs.mkdirSync(dirPath, { recursive: true });

    fs.writeFileSync(filePath, htmlWithCSS);
  } catch (error) {
    console.log(
      `Error extracting basic data for ${applicantName}:`,
      error.message
    );
  }
}

// Get contact information
async function saveContactInfo(page, data) {
  try {
    console.log(`Getting contact info for: ${data.name}`);

    const contactButton = await page.$('button:has-text("Contact")');
    if (contactButton) {
      await contactButton.click();
      await randomDelay(1000, 2000);

      // Extract email and phone
      try {
        data.email = await page.$eval(
          'a[href^="mailto:"], .email-address',
          (el) =>
            el.href ? el.href.replace("mailto:", "") : el.textContent.trim()
        );
      } catch (e) {}

      try {
        data.phone = await page.$eval(
          '[data-view-name="hiring-applicant-contact-phone"] p',
          (el) => el.textContent.trim()
        );
      } catch (e) {}

      // Close contact modal if it opened
      const closeButton = await page.$(
        'button[aria-label="Close"], .modal-close'
      );
      if (closeButton) {
        await closeButton.click();
        await randomDelay(500, 1000);
      }

      contactInfoForCSV.push(data);
    }
  } catch (error) {
    console.log(
      `Error saving contact info for ${data.name}:`,
      error.message
    );
  }

  return data;
}

// Download resume
async function downloadResume(page, data) {
  try {
    console.log(`Downloading resume for: ${data.name}`);

    // Set up download handling
    const downloadPromise = page.waitForEvent("download");

    // Look for resume download button
    const resumeButton = await page.$(
      'span:has-text("View resume"), a:has-text("View resume")'
    );
    if (resumeButton) {
      await resumeButton.click();

      // Wait for download to start
      const download = await downloadPromise;

      // Save the file with applicant name
      const fileName = `${data.name.replace(/[^a-z0-9]/gi, "_")}_resume.pdf`;
      const filePath = path.join(`./downloads/${data.name}`, fileName);
      await download.saveAs(filePath);

      data.resumeDownloaded = true;
      console.log(`Resume downloaded: ${fileName}`);
    } else {
      console.log(`No resume button found for ${data.name}`);
    }
  } catch (error) {
    console.log(
      `Error downloading resume for ${data.name}:`,
      error.message
    );
  }

  return data;
}

async function scrapeLinkedInApplications() {
  console.log("Starting LinkedIn applications scraper...");

  const browser = await chromium.launchPersistentContext(CONFIG.userDataDir, {
    headless: false,
    executablePath: CONFIG.bravePath,
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    args: [
      "--disable-blink-features=AutomationControlled",
      "--disable-dev-shm-usage",
      "--no-sandbox",
      "--disable-setuid-sandbox",
    ],
    viewport: { width: 1366, height: 768 },
  });

  const page = await browser.newPage();

  try {
    console.log("Navigating to LinkedIn job applications...");
    await page.goto(CONFIG.jobUrl);
    await randomDelay(3000, 5000);

    const handleApplication = async () => {
      let processedIndex = 0;
      let attempts = 0;
      const maxAttempts = 5;

      while (attempts < maxAttempts) {
        const applications = await page.$$(
          '[componentkey*="JOB_POSTING_ApplicantListContent"] div div div div a'
        );

        const currentTotal = applications.length;

        if (processedIndex < currentTotal) {
          attempts = 0; // Reset attempts when we find new applications

          // Process the new applications
          for (let i = processedIndex; i < currentTotal; i++) {
            try {
              console.log(`\n--- Processing application ${i + 1} ---`);

              const application = applications[i];

              if (application) {
                await humanMouseMove(page);
                await randomDelay(500, 1500);

                // Click on the application
                await applications[i].click();
                await randomDelay(2000, 4000);

                // Get applicant name
                const applicantName = await application.$("p");
                const nameText = await applicantName.textContent();

                // Download Page to Html
                await downloadPageToHtml(page, nameText);
                await downloadResume(page, {name: nameText});
                await saveContactInfo(page, { name: nameText });

                await randomDelay(2000, 5000);

                // Occasionally scroll
                if (i % 5 === 0) {
                  await page.evaluate(() =>
                    window.scrollBy(0, Math.random() * 200 - 100)
                  );
                  await humanMouseMove(page);
                }
              }
            } catch (error) {
              console.log(
                `Error processing application ${i + 1}:`,
                error.message
              );
              continue;
            }
          }

          processedIndex = currentTotal;
        } else {
          attempts++;
          console.log(
            `No new applications found (attempt ${attempts}/${maxAttempts})`
          );
        }

        // Scroll application list Container to lady load more applications
        const applicationsList = await page.$(
          '[componentkey="JOB_POSTING_ApplicantListRootContent"] [role="list"]'
        );
        if (applicationsList) {
          await applicationsList.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          await randomDelay(2000, 3000);
        }
      }
    };

    await handleApplication();

    // Save all data to CSV
    console.log("\nSaving data to CSV...");
    await csvWriter.writeRecords(contactInfoForCSV);
    console.log(`Data saved to ${CONFIG.csvFile}`);

    console.log(`\nScraping completed!`);
    console.log(`Processed: ${contactInfoForCSV.length} applications`);

  } catch (error) {
    console.error("Main scraping error:", error);
  } finally {
    await browser.close();
  }
}

scrapeLinkedInApplications().catch(console.error);
