# NPS Pages hostname gateway

Production direct-upload project: npsservices (https://npsservices.pages.dev/).
Upload only _worker.js and index.html at the ZIP root; deploy to Production.
Pages production service binding NPS_ORIGIN must target nps-service-hub (default entrypoint). Fail closed is selected. Preview hostnames intentionally return 404. The original Worker owns all website assets, validation, authentication, database and intake settings; changes deployed to the original Worker are reflected at the Pages hostname. No private credentials are duplicated. The email Apps Script's API_ORIGIN remains the existing Worker hostname, and the gateway blocks /api/internal/*, so no email automation change is necessary.
Do not rename the account-wide Workers subdomain or make any changes to other Workers. Public intake remains closed until separately approved. This is a direct-upload deployment and is not automatically published from this branch.
